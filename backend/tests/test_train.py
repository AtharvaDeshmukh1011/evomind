from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from sklearn.ensemble import RandomForestClassifier
from sklearn.pipeline import Pipeline

from evomind.ml.train import (
    FEATURE_COLUMNS,
    LABEL_COLUMN,
    EvalResult,
    _selection_key,
    train_and_evaluate,
)


def _linear_table(n: int, noise: float, seed: int) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, len(FEATURE_COLUMNS)))
    score = X @ np.linspace(1, 3, len(FEATURE_COLUMNS)) + rng.normal(scale=noise, size=n)
    df = pd.DataFrame(X, columns=FEATURE_COLUMNS)
    df[LABEL_COLUMN] = (score > np.median(score)).astype(int)
    return df


def _interaction_table(n: int, seed: int) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n, len(FEATURE_COLUMNS)))
    score = ((X[:, 0] > 0) ^ (X[:, 1] > 0)).astype(float) * 5 + rng.normal(scale=0.3, size=n)
    df = pd.DataFrame(X, columns=FEATURE_COLUMNS)
    df[LABEL_COLUMN] = (score > np.median(score)).astype(int)
    return df


def _resolve(model) -> str:
    return "logistic_regression_baseline" if isinstance(model, Pipeline) else "random_forest"


@pytest.mark.parametrize(
    "df,expected_winner",
    [
        (_linear_table(n=70, noise=0.5, seed=3), "logistic_regression_baseline"),
        (_interaction_table(n=400, seed=7), "random_forest"),
    ],
    ids=["logistic_wins", "forest_wins"],
)
def test_selected_model_is_the_reported_best_model(df, expected_winner):
    report = train_and_evaluate(df)

    assert report.best_model_name == expected_winner
    assert _resolve(report.model) == report.best_model_name


def test_selected_model_is_fitted_and_scores_probabilities():
    df = _linear_table(n=70, noise=0.5, seed=3)
    report = train_and_evaluate(df)

    scores = report.model.predict_proba(df[FEATURE_COLUMNS])[:, 1]

    assert len(scores) == len(df)
    assert ((scores >= 0) & (scores <= 1)).all()


@pytest.mark.parametrize(
    "df,expected_kind",
    [
        (_linear_table(n=70, noise=0.5, seed=3), "absolute standardized coefficient"),
        (_interaction_table(n=400, seed=7), "mean decrease in impurity"),
    ],
    ids=["logistic_coefficients", "forest_impurity"],
)
def test_feature_importances_describe_the_selected_model(df, expected_kind):
    report = train_and_evaluate(df)

    assert expected_kind in report.feature_importance_kind
    assert set(report.feature_importances) == set(FEATURE_COLUMNS)
    assert sum(report.feature_importances.values()) == pytest.approx(1.0)


def test_feature_importances_are_ranked_descending():
    report = train_and_evaluate(_interaction_table(n=400, seed=7))
    values = list(report.feature_importances.values())
    assert values == sorted(values, reverse=True)


def test_saved_model_is_the_selected_one(tmp_path):
    import joblib

    out = tmp_path / "model.joblib"
    report = train_and_evaluate(_linear_table(n=70, noise=0.5, seed=3), model_out_path=str(out))

    saved = joblib.load(out)
    assert _resolve(saved["model"]) == report.best_model_name
    assert saved["feature_columns"] == FEATURE_COLUMNS


def _result(name: str, roc_auc: float, f1: float) -> EvalResult:
    return EvalResult(
        model_name=name,
        precision=0.0,
        recall=0.0,
        f1=f1,
        roc_auc=roc_auc,
        average_precision=0.0,
        positive_rate=0.5,
        n_test=10,
    )


def test_selection_ranks_on_roc_auc_not_f1():
    higher_auc = _result("random_forest", roc_auc=0.90, f1=0.40)
    higher_f1 = _result("logistic_regression_baseline", roc_auc=0.70, f1=0.80)

    assert max([higher_f1, higher_auc], key=_selection_key) is higher_auc


def test_selection_falls_back_to_f1_when_roc_auc_ties():
    tied_low = _result("random_forest", roc_auc=0.80, f1=0.40)
    tied_high = _result("logistic_regression_baseline", roc_auc=0.80, f1=0.60)

    assert max([tied_low, tied_high], key=_selection_key) is tied_high


def test_nan_roc_auc_never_wins_by_list_order():
    nan_first = _result("random_forest", roc_auc=float("nan"), f1=0.10)
    real = _result("logistic_regression_baseline", roc_auc=0.60, f1=0.50)

    assert max([nan_first, real], key=_selection_key) is real
    assert max([real, nan_first], key=_selection_key) is real


def test_report_to_dict_carries_the_importance_kind():
    report = train_and_evaluate(_interaction_table(n=400, seed=7))
    payload = report.to_dict()

    assert payload["best_model_name"] == report.best_model_name
    assert payload["feature_importance_kind"] == report.feature_importance_kind


def test_tuning_picks_settings_by_cross_validation_on_training_files_only():
    df = _interaction_table(n=200, seed=5)
    report = train_and_evaluate(df)

    forest = report.tuning["random_forest"]
    assert forest["tuned"] and forest["folds"] == 5
    assert set(forest["params"]) == {"max_depth", "min_samples_leaf"}
    assert report.model.n_estimators == 300 or report.best_model_name != "random_forest"
    assert 0.5 < forest["cv_roc_auc"] <= 1.0
    assert set(report.tuning["logistic_regression_baseline"]["params"]) == {"C"}
    assert "tuning" in report.to_dict()


def test_tuning_is_skipped_when_too_few_bug_prone_files_to_split():
    df = _linear_table(n=40, noise=0.5, seed=3)
    df[LABEL_COLUMN] = 0
    df.loc[df.index[:3], LABEL_COLUMN] = 1
    report = train_and_evaluate(df)

    assert report.tuning["random_forest"] == {"tuned": False, "folds": 2}
    assert _resolve(report.model) == report.best_model_name


def test_untuned_training_keeps_the_fixed_settings():
    report = train_and_evaluate(_linear_table(n=70, noise=0.5, seed=3), tune=False)

    assert report.tuning == {}

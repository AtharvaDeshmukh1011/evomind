from __future__ import annotations

from langchain_core.language_models.chat_models import BaseChatModel

DEFAULT_MODELS = {
    "openai": "gpt-5.4-mini",
    "anthropic": "claude-sonnet-5-5",
    "groq": "openai/gpt-oss-120b",
    "gemini": "gemini-2.5-flash",
}
CHECK_MODELS = {"openai": "gpt-5.5"}
STRONG_MODELS = {"openai": "gpt-5.5", "anthropic": "claude-opus-5-6", "gemini": "gemini-4-carbon"}
PROVIDERS = tuple(DEFAULT_MODELS)
PROVIDER_NAMES = {"openai": "OpenAI", "anthropic": "Anthropic", "groq": "Groq", "gemini": "Google Gemini"}
REQUEST_TIMEOUT_SECONDS = 120
MAX_OUTPUT_TOKENS = 4096
GROQ_OUTPUT_TOKENS = 3000
OPENAI_OUTPUT_TOKENS = 16000


class ProviderError(ValueError):
    pass


def normalise_provider(provider: str | None) -> str:
    name = (provider or "").strip().lower()
    if name not in DEFAULT_MODELS:
        raise ProviderError(f"Unknown provider '{provider}'. Choose one of: {', '.join(PROVIDERS)}.")
    return name


def check_model(provider: str, review_model: str | None = None) -> str:
    name = normalise_provider(provider)
    return CHECK_MODELS.get(name) or review_model or DEFAULT_MODELS[name]


def strong_model(provider: str) -> str | None:
    return STRONG_MODELS.get(normalise_provider(provider))


def make_chat_model(provider: str, api_key: str, model: str | None = None) -> BaseChatModel:
    name = normalise_provider(provider)
    key = (api_key or "").strip()
    if not key:
        raise ProviderError(f"Enter your {PROVIDER_NAMES[name]} API key to run the review.")
    chosen = (model or "").strip() or DEFAULT_MODELS[name]

    if name == "openai":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(model=chosen, api_key=key, temperature=0, max_tokens=OPENAI_OUTPUT_TOKENS,
                          timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)
    if name == "anthropic":
        from langchain_anthropic import ChatAnthropic

        return ChatAnthropic(model=chosen, api_key=key, max_tokens=MAX_OUTPUT_TOKENS,
                             timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)
    if name == "groq":
        from langchain_groq import ChatGroq

        return ChatGroq(model=chosen, api_key=key, temperature=0, max_tokens=GROQ_OUTPUT_TOKENS,
                        timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)
    from langchain_google_genai import ChatGoogleGenerativeAI

    return ChatGoogleGenerativeAI(model=chosen, api_key=key, temperature=0, max_output_tokens=MAX_OUTPUT_TOKENS,
                                  timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)


RATE_LIMIT_WAIT_SECONDS = 20
MAX_RATE_LIMIT_WAIT_SECONDS = 60
RATE_LIMIT_ATTEMPTS = 6
OTHER_ATTEMPTS = 3
LONG_WAIT_SECONDS = 120
STRUCTURED_OUTPUT_METHOD = {"groq": "json_schema"}
DEFAULT_CONCURRENCY = 5
PROVIDER_CONCURRENCY = {"groq": 1}


def default_concurrency(provider: str) -> int:
    return PROVIDER_CONCURRENCY.get(provider, DEFAULT_CONCURRENCY)


NO_CREDIT = ("insufficient_quota", "exceeded your current quota", "credit balance is too low", "billing")


def classify_error(exc: BaseException) -> str:
    kind = type(exc).__name__.lower()
    status = getattr(exc, "status_code", None) or getattr(getattr(exc, "response", None), "status_code", None)
    text = f"{exc} {getattr(exc, 'code', '')} {getattr(exc, 'body', '')}".lower()
    if any(sign in text for sign in NO_CREDIT):
        return "no_credit"
    if status in (401, 403) or "authentication" in kind or "permission" in kind:
        return "auth"
    if status == 413:
        return "too_large"
    if status == 429 or "ratelimit" in kind or "resourceexhausted" in kind:
        return "rate_limit"
    if status == 404 or "notfound" in kind:
        return "model"
    if "timeout" in kind or "connection" in kind:
        return "network"
    return "other"


def structured_output_method(provider: str) -> str | None:
    return STRUCTURED_OUTPUT_METHOD.get(provider)


def _retry_after(exc: BaseException) -> float | None:
    headers = getattr(getattr(exc, "response", None), "headers", None) or {}
    try:
        value = float(headers.get("retry-after"))
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


def retry_delay(exc: BaseException, attempt: int) -> float | None:
    kind = classify_error(exc)
    if kind in ("rate_limit", "too_large"):
        if attempt >= RATE_LIMIT_ATTEMPTS:
            return None
        hinted = _retry_after(exc)
        if hinted is not None and hinted > LONG_WAIT_SECONDS:
            return None
        if hinted is not None:
            return min(hinted + 1, MAX_RATE_LIMIT_WAIT_SECONDS)
        return min(RATE_LIMIT_WAIT_SECONDS * attempt, MAX_RATE_LIMIT_WAIT_SECONDS)
    if kind in ("network", "other") and attempt < OTHER_ATTEMPTS:
        return 2.0 * attempt
    return None


def describe_error(provider: str, exc: BaseException) -> str:
    label = PROVIDER_NAMES.get(provider, provider)
    kind = classify_error(exc)
    if kind == "auth":
        return f"{label} rejected the API key. Check that it is correct and has access to this model."
    if kind == "rate_limit":
        hinted = _retry_after(exc)
        if hinted is not None and hinted > LONG_WAIT_SECONDS:
            return f"Your {label} usage limit is used up for now. Try again in about {round(hinted / 60)} minutes."
        return f"{label} rate-limited the request. Wait a minute or review fewer files."
    if kind == "no_credit":
        return (f"Your {label} account has no credit left or has reached its spending limit. "
                f"Add credit on the {label} billing page, then try again.")
    if kind == "model":
        return f"{label} does not offer the requested model to this key."
    if kind == "too_large":
        return f"This file is too large for your {label} key's per-minute token limit, even after waiting."
    if kind == "network":
        return f"Could not reach {label}. Check the network and try again."
    return f"{label} request failed ({type(exc).__name__})."

from __future__ import annotations

from langchain_core.language_models.chat_models import BaseChatModel

DEFAULT_MODELS = {
    "openai": "gpt-4o-mini",
    "anthropic": "claude-sonnet-5-5",
    "groq": "openai/gpt-oss-120b",
    "gemini": "gemini-2.5-flash",
}
PROVIDERS = tuple(DEFAULT_MODELS)
PROVIDER_NAMES = {"openai": "OpenAI", "anthropic": "Anthropic", "groq": "Groq", "gemini": "Google Gemini"}
REQUEST_TIMEOUT_SECONDS = 120
MAX_OUTPUT_TOKENS = 4096


class ProviderError(ValueError):
    pass


def normalise_provider(provider: str | None) -> str:
    name = (provider or "").strip().lower()
    if name not in DEFAULT_MODELS:
        raise ProviderError(f"Unknown provider '{provider}'. Choose one of: {', '.join(PROVIDERS)}.")
    return name


def make_chat_model(provider: str, api_key: str, model: str | None = None) -> BaseChatModel:
    name = normalise_provider(provider)
    key = (api_key or "").strip()
    if not key:
        raise ProviderError(f"Enter your {PROVIDER_NAMES[name]} API key to run the review.")
    chosen = (model or "").strip() or DEFAULT_MODELS[name]

    if name == "openai":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(model=chosen, api_key=key, temperature=0, max_tokens=MAX_OUTPUT_TOKENS,
                          timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)
    if name == "anthropic":
        from langchain_anthropic import ChatAnthropic

        return ChatAnthropic(model=chosen, api_key=key, max_tokens=MAX_OUTPUT_TOKENS,
                             timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)
    if name == "groq":
        from langchain_groq import ChatGroq

        return ChatGroq(model=chosen, api_key=key, temperature=0, max_tokens=MAX_OUTPUT_TOKENS,
                        timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)
    from langchain_google_genai import ChatGoogleGenerativeAI

    return ChatGoogleGenerativeAI(model=chosen, api_key=key, temperature=0, max_output_tokens=MAX_OUTPUT_TOKENS,
                                  timeout=REQUEST_TIMEOUT_SECONDS, max_retries=2)


RATE_LIMIT_WAIT_SECONDS = 20


def classify_error(exc: BaseException) -> str:
    kind = type(exc).__name__.lower()
    status = getattr(exc, "status_code", None) or getattr(getattr(exc, "response", None), "status_code", None)
    if status in (401, 403) or "authentication" in kind or "permission" in kind:
        return "auth"
    if status == 429 or "ratelimit" in kind or "resourceexhausted" in kind:
        return "rate_limit"
    if status == 404 or "notfound" in kind:
        return "model"
    if "timeout" in kind or "connection" in kind:
        return "network"
    return "other"


def retry_delay(exc: BaseException, attempt: int) -> float | None:
    kind = classify_error(exc)
    if kind == "rate_limit":
        return RATE_LIMIT_WAIT_SECONDS * attempt
    if kind in ("network", "other"):
        return 2.0 * attempt
    return None


def describe_error(provider: str, exc: BaseException) -> str:
    label = PROVIDER_NAMES.get(provider, provider)
    kind = classify_error(exc)
    if kind == "auth":
        return f"{label} rejected the API key. Check that it is correct and has access to this model."
    if kind == "rate_limit":
        return f"{label} rate-limited the request. Wait a minute or review fewer files."
    if kind == "model":
        return f"{label} does not offer the requested model to this key."
    if kind == "network":
        return f"Could not reach {label}. Check the network and try again."
    return f"{label} request failed ({type(exc).__name__})."

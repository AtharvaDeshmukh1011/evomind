from __future__ import annotations

import json
from typing import TypeVar

import groq
from pydantic import BaseModel, ValidationError

MODEL = "openai/gpt-oss-120b"

T = TypeVar("T", bound=BaseModel)


class LLMError(RuntimeError):
    pass


def _strip_fences(text: str) -> str:
    text = text.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.startswith("json"):
            text = text[4:]
    return text.strip()


def ask_for_json(
    system_prompt: str,
    user_prompt: str,
    schema: type[T],
    max_tokens: int,
    client: groq.Groq | None = None,
) -> T:
    try:
        client = client or groq.Groq()
        response = client.chat.completions.create(
            model=MODEL,
            max_tokens=max_tokens,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        )
    except groq.AuthenticationError as exc:
        raise LLMError("Groq API key missing or invalid — set GROQ_API_KEY.") from exc
    except groq.RateLimitError as exc:
        raise LLMError("Rate limited by the Groq API — try again shortly.") from exc
    except groq.APIStatusError as exc:
        raise LLMError(f"Groq API error: {exc.message}") from exc
    except groq.APIConnectionError as exc:
        raise LLMError("Could not reach the Groq API — check network connectivity.") from exc
    except groq.GroqError as exc:
        raise LLMError("Groq API key missing or invalid — set GROQ_API_KEY.") from exc

    text = _strip_fences(response.choices[0].message.content or "")
    try:
        return schema.model_validate(json.loads(text))
    except (json.JSONDecodeError, ValidationError) as exc:
        raise LLMError(f"Could not parse the model's response as JSON: {exc}") from exc

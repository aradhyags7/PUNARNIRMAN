"""PUNARNIRMAN FastAPI application."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.routes import router
from app.config import Settings
from app.schemas import ErrorResponse
from app.services.planning import ReplanConflict
from app.services.runtime import open_runtime
from app.storage import IdempotencyConflictError, NotFoundError, StorageError
from app.storage.job_work import QueueFullError
from app.redevelopment.projects import WorkflowError
from app.redevelopment.routes import router as redevelopment_router

LOG = logging.getLogger(__name__)


def error_response(status: int, code: str, message: str, *, headers: dict[str, str] | None = None) -> JSONResponse:
    payload = ErrorResponse(error={"code": code, "message": message})
    return JSONResponse(payload.model_dump(), status_code=status, headers=headers)


class RequestBodyLimit:
    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST":
            await self.app(scope, receive, send)
            return

        body = bytearray()
        limit = max(self.max_bytes, 96_000) if scope["path"].startswith("/api/v2/") else self.max_bytes
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(body) + len(chunk) > limit:
                await error_response(413, "BODY_TOO_LARGE", "The request body is too large.")(scope, receive, send)
                return
            body.extend(chunk)
            if not message.get("more_body", False):
                break

        delivered = False

        async def replay() -> Message:
            nonlocal delivered
            if delivered:
                return await receive()
            delivered = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}

        await self.app(scope, replay, send)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        with open_runtime(settings, seed_catalog=True) as runtime:
            application.state.runtime = runtime
            yield

    app = FastAPI(title="PUNARNIRMAN", version="1.0", lifespan=lifespan)
    app.add_middleware(RequestBodyLimit, max_bytes=settings.max_request_bytes)
    app.add_middleware(
        CORSMiddleware, allow_origins=list(settings.allowed_origins),
        allow_methods=["GET", "POST"], allow_headers=["Content-Type", "Idempotency-Key"],
    )
    app.include_router(router)
    app.include_router(redevelopment_router)

    @app.exception_handler(WorkflowError)
    async def workflow_error(_request: Request, exc: WorkflowError) -> JSONResponse:
        return error_response(exc.status, HTTPStatus(exc.status).name, str(exc))

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_request: Request, exc: RequestValidationError) -> JSONResponse:
        errors = exc.errors()
        field = ".".join(str(part) for part in errors[0]["loc"]) if errors else "request"
        return error_response(422, "INVALID_REQUEST", f"Invalid value at {field}.")

    @app.exception_handler(HTTPException)
    async def http_error(_request: Request, exc: HTTPException) -> JSONResponse:
        code = HTTPStatus(exc.status_code).name
        return error_response(exc.status_code, code, str(exc.detail), headers=exc.headers)

    @app.exception_handler(NotFoundError)
    async def not_found(_request: Request, _exc: NotFoundError) -> JSONResponse:
        return error_response(404, "NOT_FOUND", "The requested resource was not found.")

    @app.exception_handler(IdempotencyConflictError)
    @app.exception_handler(ReplanConflict)
    async def conflict(_request: Request, exc: ValueError | IdempotencyConflictError) -> JSONResponse:
        return error_response(409, "CONFLICT", str(exc))

    @app.exception_handler(QueueFullError)
    async def queue_full(_request: Request, exc: QueueFullError) -> JSONResponse:
        return error_response(429, "QUEUE_FULL", str(exc), headers={"Retry-After": "5"})

    @app.exception_handler(ValueError)
    async def invalid_scenario(_request: Request, exc: ValueError) -> JSONResponse:
        return error_response(400, "INVALID_SCENARIO", str(exc))

    @app.exception_handler(StorageError)
    async def storage_unavailable(_request: Request, exc: StorageError) -> JSONResponse:
        LOG.error("Storage request failed", exc_info=exc)
        return error_response(503, "STORAGE_UNAVAILABLE", "Required plan storage is unavailable.")

    @app.exception_handler(Exception)
    async def internal_error(_request: Request, exc: Exception) -> JSONResponse:
        LOG.error("Unhandled API error", exc_info=exc)
        return error_response(500, "INTERNAL_ERROR", "The planning service could not handle this request.")

    return app


app = create_app()

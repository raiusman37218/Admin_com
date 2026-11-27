import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { FastifyReply, FastifyRequest } from "fastify";
import pino from "pino";
import { ZodError } from "zod";
import { createErrorReporter, type ErrorReporter } from "@commerce-os/shared";
import { getEnv } from "../../config/env";

const REQUEST_ID_RX = /^[a-zA-Z0-9._-]{1,64}$/;

const errorLogger = pino({
  name: "http-exception",
  base: {
    service: "commerce-os-api",
    env: process.env.NODE_ENV || "development",
    ...(process.env.APP_RELEASE ? { release: process.env.APP_RELEASE } : {}),
  },
  level:
    process.env.LOG_LEVEL ||
    (process.env.NODE_ENV === "test"
      ? "silent"
      : process.env.NODE_ENV === "production"
        ? "info"
        : "debug"),
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "password",
    "apiToken",
    "apiSecret",
    "accessToken",
    "smtpPass",
    "totp",
  ],
});

let cachedReporter: ErrorReporter | null = null;

function getExceptionReporter(): ErrorReporter {
  if (cachedReporter) return cachedReporter;
  const env = getEnv();
  cachedReporter = createErrorReporter({
    service: "commerce-os-api",
    environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV,
    release: env.APP_RELEASE || undefined,
    sentryDsn: env.SENTRY_DSN || undefined,
    alertWebhookUrl: env.ERROR_ALERT_WEBHOOK_URL || undefined,
  });
  return cachedReporter;
}

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const isProd = getEnv().NODE_ENV === "production";
    const safePath = String(request.url || "").split("?")[0];
    const headerRequestId = String(request.headers["x-request-id"] || "").trim();
    const rawRequestId =
      headerRequestId ||
      String((request as unknown as { id?: unknown }).id || "").trim();
    const requestId = REQUEST_ID_RX.test(rawRequestId) ? rawRequestId : "";

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = "INTERNAL_ERROR";
    let message = "An unexpected error occurred.";
    let details: unknown;

    if (exception instanceof ZodError) {
      status = HttpStatus.BAD_REQUEST;
      code = "VALIDATION_ERROR";
      message = exception.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      details = exception.issues;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = String(HttpStatus[status] || "HTTP_ERROR");
      const body = exception.getResponse();
      if (typeof body === "string") {
        message = body;
      } else if (body && typeof body === "object") {
        const obj = body as Record<string, unknown>;
        const rawMsg = obj.message || obj.error || exception.message;
        message = Array.isArray(rawMsg) ? rawMsg.join("; ") : String(rawMsg);
        code = String(obj.code || code);
        details = obj.details;
      }
    } else if (exception instanceof Error) {
      message = isProd ? "Internal server error." : exception.message;
    }

    if (status >= 500) {
      errorLogger.error(
        {
          status,
          code,
          method: request.method,
          path: safePath,
          requestId: requestId || undefined,
          err:
            exception instanceof Error
              ? { name: exception.name, message: exception.message, stack: exception.stack }
              : exception,
        },
        "Unhandled server exception",
      );
      void getExceptionReporter().captureException(exception, {
        requestId: requestId || undefined,
        method: request.method,
        path: safePath,
        status,
        code,
      });
    } else if (status >= 400) {
      errorLogger.debug(
        {
          status,
          code,
          method: request.method,
          path: safePath,
          requestId: requestId || undefined,
          message,
        },
        "Client HTTP exception",
      );
    }

    if (requestId) {
      reply.header("x-request-id", requestId);
    }

    reply.status(status).send({
      success: false,
      error: message,
      details: {
        code,
        message,
        ...(details ? { fields: details } : {}),
        path: safePath,
        ...(requestId ? { requestId } : {}),
        timestamp: new Date().toISOString(),
      },
    });
  }
}

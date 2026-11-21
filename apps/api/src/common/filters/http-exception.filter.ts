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
import { getEnv } from "../../config/env";

const errorLogger = pino({
  name: "http-exception",
  level: process.env.NODE_ENV === "test" ? "silent" : process.env.NODE_ENV === "production" ? "info" : "debug",
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "password",
    "apiToken",
    "apiSecret",
    "accessToken",
  ],
});

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const isProd = getEnv().NODE_ENV === "production";
    const safePath = String(request.url || "").split("?")[0];
    const requestId = String(request.headers["x-request-id"] || "");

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
    } else if (status >= 400) {
      errorLogger.debug(
        { status, code, method: request.method, path: safePath, requestId: requestId || undefined, message },
        "Client HTTP exception",
      );
    }

    reply.status(status).send({
      success: false,
      error: message,
      details: {
        code,
        message,
        ...(details ? { fields: details } : {}),
        path: safePath,
        timestamp: new Date().toISOString(),
      },
    });
  }
}

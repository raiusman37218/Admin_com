import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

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
      const body = exception.getResponse();
      if (typeof body === "string") {
        message = body;
      } else if (body && typeof body === "object") {
        const obj = body as Record<string, unknown>;
        message = String(obj.message || obj.error || exception.message);
        code = String(obj.code || HttpStatus[status] || "HTTP_ERROR");
        details = obj.details;
      }
    } else if (exception instanceof Error) {
      message =
        process.env.NODE_ENV === "production"
          ? "Internal server error."
          : exception.message;
    }

    reply.status(status).send({
      success: false,
      error: message,
      details: {
        code,
        message,
        ...(details ? { fields: details } : {}),
        path: request.url,
        timestamp: new Date().toISOString(),
      },
    });
  }
}

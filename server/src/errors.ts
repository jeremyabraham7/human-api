import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export interface ApiError {
  code: number;
  summary: string;
  message: string;
  detail: string;
  resolution: string;
  confidence: "observed" | "partial" | "unexplained";
}

const specPath = fileURLToPath(new URL("../../spec/errors.yaml", import.meta.url));
const { errors } = parse(readFileSync(specPath, "utf8")) as {
  errors: Record<string, ApiError>;
};

export type ErrorType = keyof typeof errors;

export function lookup(type: string): ApiError {
  const err = errors[type];
  if (!err) throw new Error(`Unknown error type: ${type}`);
  return err;
}

/** Builds the wire representation of an error. Resolution is always included;
 *  integrators who read only the message reliably retry when they should not. */
export function body(type: string) {
  const { message, resolution } = lookup(type);
  return { error: { type, message, resolution } };
}

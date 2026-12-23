export interface SaosDiagnostic {
  line?: number;
  severity?: string;
  code?: string;
  message?: string;
  src_line?: string;
}

export interface SaosValidation {
  valid: boolean;
  message?: string;
  details?: SaosDiagnostic[];
  prior?: { index: number; errors: number }[];
  validatorVersion?: string;
  sessionWarning?: string;
}

export function validateSaosCli(options: {
  cli: string;
  saosVersion: string;
  platform: string;
  priorCli?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<SaosValidation>;
export function previewSaosXml(options: {
  cli: string;
  saosVersion: string;
  platform: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{ xml: string; validation: SaosValidation; validatorVersion: string; sessionWarning?: string }>;
export const DEFAULT_TRANSLATOR_URL: string;
export const DEFAULT_SAOS_VERSION: string;

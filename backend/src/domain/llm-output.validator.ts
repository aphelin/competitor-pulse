import { DOMAIN_CONSTANTS } from '../common/constants';

export type LlmOutputValidationResult =
  | { readonly valid: true; readonly summary: string }
  | { readonly valid: false; readonly reason: string };

const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const UNUSABLE_OUTPUT_PATTERNS: readonly RegExp[] = [
  /^null$/i,
  /^undefined$/i,
  /^n\/a$/i,
  /^none$/i,
  /^error[:\s]/i,
  /^(?:i cannot|i'm sorry|as an ai language model)/i,
  /^\{[\s\S]*\}$/,
  /SECURITY RULE/i,
];

function stripWrappingFormatting(raw: string): string {
  let cleaned = raw.trim();

  if (cleaned.startsWith('```') && cleaned.endsWith('```')) {
    cleaned = cleaned.replace(/^```[a-zA-Z]*\s*/, '').replace(/\s*```$/, '').trim();
  }

  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  return cleaned.replace(/\s+/g, ' ').trim();
}

export function validateLlmSummaryOutput(
  raw: string | null | undefined,
): LlmOutputValidationResult {
  if (typeof raw !== 'string') {
    return { valid: false, reason: 'LLM response was empty or non-string.' };
  }

  if (raw.length > DOMAIN_CONSTANTS.LLM_RAW_RESPONSE_MAX_LENGTH) {
    return {
      valid: false,
      reason: `LLM raw response exceeded maximum allowed length (${DOMAIN_CONSTANTS.LLM_RAW_RESPONSE_MAX_LENGTH} chars).`,
    };
  }

  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return { valid: false, reason: 'LLM response contained disallowed control characters.' };
  }

  const cleaned = stripWrappingFormatting(raw);

  if (cleaned.length < DOMAIN_CONSTANTS.LLM_SUMMARY_MIN_LENGTH) {
    return {
      valid: false,
      reason: `LLM summary too short (${cleaned.length} chars; minimum ${DOMAIN_CONSTANTS.LLM_SUMMARY_MIN_LENGTH}).`,
    };
  }

  if (cleaned.length > DOMAIN_CONSTANTS.LLM_SUMMARY_MAX_LENGTH) {
    return {
      valid: false,
      reason: `LLM summary too long (${cleaned.length} chars; maximum ${DOMAIN_CONSTANTS.LLM_SUMMARY_MAX_LENGTH}).`,
    };
  }

  for (const pattern of UNUSABLE_OUTPUT_PATTERNS) {
    if (pattern.test(cleaned)) {
      return { valid: false, reason: 'LLM returned an unusable or refusal response.' };
    }
  }

  return { valid: true, summary: cleaned };
}

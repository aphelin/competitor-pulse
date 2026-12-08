import { DOMAIN_CONSTANTS } from '../common/constants';

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  euro: '€',
  pound: '£',
  copy: '©',
  reg: '®',
  trade: '™',
};

const HTML_ENTITY_PATTERN = /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g;
const WHITESPACE_RUN_PATTERN = /[\s\u00A0]+/g;
const NUL_BYTE_PATTERN = /\u0000/g;

function isValidUnicodeScalar(codePoint: number): boolean {
  if (!Number.isInteger(codePoint)) {
    return false;
  }
  if (codePoint < 1 || codePoint > DOMAIN_CONSTANTS.MAX_UNICODE_CODE_POINT) {
    return false;
  }
  return (
    codePoint < DOMAIN_CONSTANTS.UNICODE_SURROGATE_MIN ||
    codePoint > DOMAIN_CONSTANTS.UNICODE_SURROGATE_MAX
  );
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(
    HTML_ENTITY_PATTERN,
    (
      match,
      hexCode: string | undefined,
      decCode: string | undefined,
      named: string | undefined,
    ) => {
      if (hexCode !== undefined) {
        const codePoint = Number.parseInt(hexCode, 16);
        return isValidUnicodeScalar(codePoint) ? String.fromCodePoint(codePoint) : match;
      }
      if (decCode !== undefined) {
        const codePoint = Number.parseInt(decCode, 10);
        return isValidUnicodeScalar(codePoint) ? String.fromCodePoint(codePoint) : match;
      }
      if (named !== undefined) {
        const replacement = NAMED_HTML_ENTITIES[named.toLowerCase()];
        return replacement ?? match;
      }
      return match;
    },
  );
}

export function normalizeText(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(NUL_BYTE_PATTERN, '')
    .normalize('NFC')
    .replace(WHITESPACE_RUN_PATTERN, ' ')
    .trim();
}

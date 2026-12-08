import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BACKEND_SRC = resolve(process.cwd(), 'backend', 'src');
const FORBIDDEN_PATTERNS = [
  /listing-source-server/i,
  /listings\.json/i,
  /files\/listing-source/i,
];

function collectFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (fullPath.endsWith('.ts') || fullPath.endsWith('.js')) {
      results.push(fullPath);
    }
  }
  return results;
}

const files = collectFiles(BACKEND_SRC);
if (files.length === 0) {
  console.error('No backend source files found.');
  process.exit(1);
}

const violations = [];
for (const file of files) {
  const content = readFileSync(file, 'utf8');
  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.test(content)) {
      violations.push(`${file} matched forbidden pattern ${pattern}`);
    }
  }
}

if (violations.length > 0) {
  console.error('Source isolation violations detected:');
  for (const violation of violations) {
    console.error(` - ${violation}`);
  }
  process.exit(1);
}

console.log(`Checked ${files.length} backend files.`);
console.log('SOURCE_ISOLATION_VERIFIED');

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourcePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../node_modules/whatsapp-web.js/src/util/Injected/Utils.js',
);
const source = await readFile(sourcePath, 'utf8');
const legacyCall = 'mediaMetadata: msg.avParams(),';
const fixedCall = [
  'mediaMetadata: window',
  "                                  .require('WAWebMediaMetadata')",
  '                                  .mediaMetadata(msg),',
].join('\n');
const legacyCalls = source.split(legacyCall).length - 1;

if (legacyCalls === 0) {
  if (!source.includes(fixedCall)) {
    throw new Error('Unexpected whatsapp-web.js channel media implementation');
  }
} else if (legacyCalls !== 1) {
  throw new Error(`Expected one legacy whatsapp-web.js media call; found ${legacyCalls}`);
} else {
  await writeFile(sourcePath, source.replace(legacyCall, fixedCall));
}

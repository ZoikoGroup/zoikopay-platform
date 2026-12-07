import { readFile,writeFile } from 'node:fs/promises';
import openapiTS,{astToString} from 'openapi-typescript';
import YAML from 'yaml';
const document=YAML.parse(await readFile('packages/contracts/openapi.yaml','utf8'));
await writeFile('packages/contracts/src/api.generated.ts',astToString(await openapiTS(document)));
await writeFile('packages/contracts/src/document.generated.ts',`// Generated from openapi.yaml. Do not edit.\nexport const document = ${JSON.stringify(document,null,2)} as const;\n`);

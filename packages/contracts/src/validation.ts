import { Ajv2020 } from 'ajv/dist/2020.js';
import { document } from './document.generated.js';
const ajv = new Ajv2020({ allErrors: true, strict: true });
const validators = new Map<string, ReturnType<typeof ajv.compile>>();
for (const methods of Object.values(document.paths))
    for (const operation of Object.values(methods)) {
        const op = operation as unknown as {
            operationId: string;
            requestBody?: {
                content: {
                    'application/json': {
                        schema: object;
                    };
                };
            };
        };
        const schema = op.requestBody?.content['application/json'].schema;
        if (schema)
            validators.set(op.operationId, ajv.compile(schema));
    }
export function validBody(operation: string, input: unknown): boolean { const validate = validators.get(operation); return validate ? Boolean(validate(input)) : false; }
/** Contract checks used by integration tests and by generated-client maintainers. */
export function validResponse(operationId: string, status: number, input: unknown): boolean {
    const key = operationId + ':response:' + status;
    let validate = validators.get(key);
    if (!validate) {
        let schema: object | undefined;
        for (const methods of Object.values(document.paths))
            for (const value of Object.values(methods)) {
                const op = value as unknown as {
                    operationId: string;
                    responses: Record<string, {
                        content?: {
                            'application/json': {
                                schema: object;
                            };
                        };
                    }>;
                };
                if (op.operationId === operationId)
                    schema = (op.responses[String(status)] ?? op.responses.default)?.content?.['application/json'].schema;
            }
        if (!schema)
            return false;
        const body = JSON.parse(JSON.stringify({ $defs: document.components.schemas, ...schema }).replaceAll('#/components/schemas/', '#/$defs/'));
        validate = ajv.compile(body);
        validators.set(key, validate);
    }
    return Boolean(validate(input));
}
/** Apply the same declared body constraints to every documented command route. */
export function validOperationBody(method:string,path:string,input:unknown):boolean {
    if(method!=='POST')return true;
    for(const [template,methods] of Object.entries(document.paths)) {
        const operation=(methods as unknown as {post?:{operationId:string;requestBody?:unknown}}).post;
        if(operation && new RegExp('^'+template.replace(/\{[^}]+\}/g,'[^/]+')+'$').test(path))return !operation.requestBody || validBody(operation.operationId,input);
    }
    return true;
}

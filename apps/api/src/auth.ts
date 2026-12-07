import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Problem } from '@zoiko/shared-kernel';
export function verifier(issuer: string, audience: string, jwksUrl?: string,consoleBridgeKey?:string) {
    const keys = createRemoteJWKSet(new URL(jwksUrl ?? `${issuer}/protocol/openid-connect/certs`));
    return async (authorization: string | undefined,tenant?:string): Promise<string> => {
        if(authorization?.startsWith('ConsoleSession ')){
            if(!consoleBridgeKey||!/^[a-f0-9]{64}$/.test(consoleBridgeKey)||/^0+$/.test(consoleBridgeKey))throw new Problem(401,'console_session_disabled','Console session authentication is unavailable');
            try{const {payload}=await jwtVerify(authorization.slice(15),Buffer.from(consoleBridgeKey,'hex'),{issuer:'zoiko-local-console',audience,algorithms:['HS256'],requiredClaims:['sub','exp','iat','jti'],maxTokenAge:'60s',clockTolerance:5});if(payload.tenant!==tenant||!tenant||!/^console:[a-f0-9-]{36}$/.test(payload.sub??'')||typeof payload.iat!=='number'||typeof payload.exp!=='number'||payload.exp-payload.iat>60||payload.exp<=Math.floor(Date.now()/1000)||payload.iat>Math.floor(Date.now()/1000)+5)throw Error('Invalid delegation');return payload.sub!;}catch{throw new Problem(401,'invalid_console_session','Invalid or expired console identity delegation');}
        }
        if (!authorization?.startsWith('Bearer '))
            throw new Problem(401, 'authentication_required', 'A valid access token is required');
        try {
            const { payload } = await jwtVerify(authorization.slice(7), keys, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'iat'] });
            if (!payload.sub || payload.sub.startsWith('console:'))
                throw new Error('Missing subject');
            return payload.sub;
        }
        catch {
            throw new Problem(401, 'invalid_token', 'Invalid or expired access token');
        }
    };
}

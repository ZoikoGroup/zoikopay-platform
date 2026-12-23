// Regenerates the Apple Pay token test fixtures with OpenSSL:
//   node test/fixtures/applepay/generate.mjs
//
// The fixtures copy Apple's EC_v1 PKPaymentToken format (detached PKCS #7 signature over
// ephemeralPublicKey || data || transactionId || applicationData, signer chain leaf -> intermediate)
// but are signed by a throwaway TEST certificate chain, never by Apple. Tests trust `test-root.pem`
// explicitly; production code trusts only Apple Root CA - G3. Private keys are deleted after signing.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = path.dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(path.join(tmpdir(), 'applepay-fixtures-'));
const openssl = (...args) => execFileSync('openssl', args, { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] });
const f = name => path.join(work, name);

const ext = `
[root]
basicConstraints = critical, CA:true
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
[intermediate]
basicConstraints = critical, CA:true, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
1.2.840.113635.100.6.2.14 = ASN1:NULL
[leaf]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
1.2.840.113635.100.6.29 = ASN1:NULL
[leaf_no_marker]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
`;
writeFileSync(f('ext.cnf'), ext);

function key(name) {
  openssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', f(`${name}.key`));
}
function selfSigned(name, cn) {
  key(name);
  openssl('req', '-new', '-x509', '-key', f(`${name}.key`), '-subj', `/CN=${cn}/O=Zoiko Pay TEST fixture`, '-days', '7300',
    '-sha256', '-extensions', 'root', '-config', f('ext.cnf'), '-out', f(`${name}.pem`));
}
function issued(name, cn, issuer, section) {
  key(name);
  openssl('req', '-new', '-key', f(`${name}.key`), '-subj', `/CN=${cn}/O=Zoiko Pay TEST fixture`, '-out', f(`${name}.csr`),
    '-config', f('ext.cnf'));
  openssl('x509', '-req', '-in', f(`${name}.csr`), '-CA', f(`${issuer}.pem`), '-CAkey', f(`${issuer}.key`), '-CAcreateserial',
    '-days', '7300', '-sha256', '-extfile', f('ext.cnf'), '-extensions', section, '-out', f(`${name}.pem`));
}

// `req` needs a [req] section when -config is given.
writeFileSync(f('ext.cnf'), `[req]\ndistinguished_name = dn\n[dn]\n${ext}`);
selfSigned('test-root', 'Zoiko Pay TEST Apple Pay Root');
selfSigned('untrusted-root', 'Zoiko Pay TEST Untrusted Root');
issued('intermediate', 'Zoiko Pay TEST Apple Pay Intermediate', 'test-root', 'intermediate');
issued('leaf', 'Zoiko Pay TEST Apple Pay Leaf', 'intermediate', 'leaf');
issued('leaf-no-marker', 'Zoiko Pay TEST Leaf Without Marker', 'intermediate', 'leaf_no_marker');

function token(signer, file, opts = {}) {
  key('ephemeral');
  const ephemeralDer = openssl('ec', '-in', f('ephemeral.key'), '-pubout', '-outform', 'DER');
  const data = randomBytes(96);
  const transactionId = randomBytes(32).toString('hex');
  const applicationData = createHash('sha256').update('zoiko-pay-test-order').digest('hex');
  const signed = Buffer.concat([ephemeralDer, data, Buffer.from(transactionId, 'hex'), Buffer.from(applicationData, 'hex')]);
  writeFileSync(f('content.bin'), signed);
  const signature = openssl('cms', '-sign', '-binary', '-in', f('content.bin'), '-signer', f(`${signer}.pem`), '-inkey',
    f(`${signer}.key`), '-certfile', f('intermediate.pem'), '-md', 'sha256', '-nosmimecap', '-outform', 'DER');
  const pkToken = {
    paymentData: {
      version: 'EC_v1',
      data: data.toString('base64'),
      signature: signature.toString('base64'),
      header: {
        ephemeralPublicKey: ephemeralDer.toString('base64'),
        publicKeyHash: createHash('sha256').update('zoiko-pay-test-merchant-processing-key').digest('base64'),
        transactionId,
        applicationData,
      },
    },
    paymentMethod: { displayName: 'Visa 0224', network: 'Visa', type: 'debit' },
    transactionIdentifier: transactionId.toUpperCase(),
  };
  if (file) writeFileSync(path.join(out, file), `${JSON.stringify(pkToken, null, 2)}\n`);
  return opts.returnToken ? pkToken : signature;
}

const sig = token('leaf', 'token.json');
token('leaf-no-marker', 'token-no-leaf-marker.json');
// Distinct single-use tokens for end-to-end payment tests (each transactionId may be used once).
const batch = Array.from({ length: 12 }, () => token('leaf', undefined, { returnToken: true }));
writeFileSync(path.join(out, 'tokens.json'), `${JSON.stringify(batch, null, 2)}\n`);
writeFileSync(path.join(out, 'test-root.pem'), readFileSync(f('test-root.pem')));
writeFileSync(path.join(out, 'untrusted-root.pem'), readFileSync(f('untrusted-root.pem')));
writeFileSync(f('sig.der'), sig);
const signingTime = /signingTime[\s\S]*?UTCTIME:\s*(.+)/.exec(
  openssl('cms', '-cmsout', '-print', '-inform', 'DER', '-in', f('sig.der')).toString(),
)?.[1]?.trim();
writeFileSync(path.join(out, 'meta.json'), `${JSON.stringify({ signingTime: new Date(signingTime ?? '').toISOString() }, null, 2)}\n`);
rmSync(work, { recursive: true, force: true });
process.stdout.write(`Apple Pay TEST fixtures written to ${out}\n`);

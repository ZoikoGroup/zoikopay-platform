import { OnboardingExtras } from './OnboardingExtras';
import { PasskeyFlowDialog } from './PasskeyFlowDialog';
import { BackupCodeDialog } from './BackupCodeDialog';
import { createOrVerifyPasskey } from '../services/passkeys';
import { startAuthentication } from '@simplewebauthn/browser';
import { callingCodes, subdivisions } from '../../../backend/src/onboarding/representative';
import { countryConfig } from '../../../backend/src/onboarding/countryConfig';
import { RepresentativeVerification } from './RepresentativeVerification';
import { supportsVerification } from '../../../backend/src/onboarding/policy';
import { countryTax } from '../../../backend/src/onboarding/countryTax';
import { countries as countryCatalogue } from '../../../backend/src/onboarding/countries';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { http, request, ApiError } from '../services/http';
import { Card } from '../components/Card';
import { blankProfile, ifscBank, newPerson, steps, stages, sidebarSteps, sidebarKey, labels, referenceHeadings, referenceDescriptions, normalStep, issuesForStep, type Profile, type Requirement } from './onboardingModel';
import '../styles/onboarding.css';
interface Doc {
    id: string;
    slot: string;
    type: string;
    filename: string;
    scan: string;
    active: boolean;
    expiry?: string;
    source?: string;
}
interface App {
    id: string;
    version: number;
    state: string;
    step: string;
    profile: Profile;
    documents: Doc[];
    requirements: Requirement[];
    issues: {
        path: string;
        message: string;
    }[];
    checks: {
        kind: string;
        state: string;
        reason: string;
        slot: string;
        source: string;
    }[];
    information?: string;
    decisions: {
        action: string;
        reason: string;
        at: string;
    }[];
    notifications?: { id: string; message: string; readAt?: string }[];
    hostedSessions?: { id: string; subject: string; state: string; createdAt: string; reason?: string }[];
    reviewAssignment?: { actor: string; at: string };
    escalation?: { reason: string; resolvedBy?: string };
    submitted?: string;
    paymentEligibility?: { kyc: string; reason: string; capabilities: { capability: string; decision: string; activation: string }[] };
    corrections?: string[];
}
interface Options {
    terms: string;
    policy: string;
    entityTypes: Profile['entity'][];
    tenantIds: string[];
    reviewer: boolean;
    databaseConfigured: boolean;
    countries?: { code: string; label: string; available: boolean; policy?: string | null }[];
    extras: {
        id: string;
        status: string;
        reason: string;
    }[];
}
interface Security {
    methods: string[];
    confirmed: boolean;
    accountUrl: string;
}
type Listed = {
    draftName?: string;
    id: string;
    legalName: string;
    state: string;
    version: number;
};
const title = (step: string) => steps.find(s => s[0] === step)?.[1] ?? 'Business registration';
export function MerchantOnboarding({ applicationId, resumeStep, onApplicationChange, onExit }: { applicationId?: string; resumeStep?: string; onApplicationChange?: () => void; onExit?: () => void } = {}) {
    const [options, setOptions] = useState<Options>();
    const [tenant, setTenant] = useState('');
    const [items, setItems] = useState<Listed[]>([]);
    const [resumeApplication,setResumeApplication]=useState<Listed|null>(null);
    const [sandboxName,setSandboxName]=useState('');
    const [registrationReady,setRegistrationReady]=useState(false);
    const [record, setRecord] = useState<App>();
    const [profile, setProfile] = useState<Profile>(blankProfile);
    const [step, setStep] = useState('businessType');
    const [navigationOpen,setNavigationOpen]=useState(false);
    // A new or restarted registration asks for the business location first; the business types for that country open after it.
    const [locationFirst,setLocationFirst]=useState(false);
    // Which field's Copy button was just used, to show a tick for a moment.
    const [copied,setCopied]=useState('');
    // What the person is typing in the Business location box; null shows the chosen country.
    const [locationQuery,setLocationQuery]=useState<string|null>(null);
    const [error, setError] = useState('');
    const [fields, setFields] = useState<{
        path: string;
        message: string;
    }[]>([]);
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const uploadController = useRef<AbortController | undefined>(undefined);
    const [uploading, setUploading] = useState(false);
    const [selectedDoc, setSelectedDoc] = useState('');
    const [docType, setDocType] = useState('');
    const [issued, setIssued] = useState('');
    const [expiry, setExpiry] = useState('');
    const [testMedia, setTestMedia] = useState(false);
    const securityWindow = useRef<Window | null>(null);
    const [enrolling, setEnrolling] = useState(false);
    const [security, setSecurity] = useState<Security>();
    const [consent, setConsent] = useState({ authority: false, accuracy: false, external: false, test: false });
    const [provider, setProvider] = useState<{ configured: boolean; biometricCapture: boolean; reason: string }>();
    const [hostedSubject, setHostedSubject] = useState('business');
    const [hostedConsent, setHostedConsent] = useState(false);
    const [biometricConsent, setBiometricConsent] = useState(false);
    const [captureUrl, setCaptureUrl] = useState('');
    const heading = useRef<HTMLHeadingElement>(null);
    const [validationVisible, setValidationVisible] = useState(false);
    const [supportPhoneCountry, setSupportPhoneCountry] = useState('');
    const [categorySearch, setCategorySearch] = useState('');
    const [applicationSearch, setApplicationSearch] = useState('');
    const [applicationFilter, setApplicationFilter] = useState('ALL');
    const [applicationCursor, setApplicationCursor] = useState<string>();
    const [applicationPage, setApplicationPage] = useState(0);
    const [reason, setReason] = useState('');
    const [correctionIds, setCorrectionIds] = useState<string[]>([]);
    const [history, setHistory] = useState<Record<string, unknown>[]>([]);
    const current = useRef<App | undefined>(undefined);
    const saved = useRef('');
    const [savedFingerprint, setSavedFingerprint] = useState('');
    const chain = useRef(Promise.resolve());
    const pending = useRef<{
        fingerprint: string;
        key: string;
    } | undefined>(undefined);
    const api = (path: string) => '/api/v1/onboarding' + path + (path.includes('?') ? '&' : '?') + 'tenant=' + encodeURIComponent(tenant);
    const explain = useCallback((e: unknown) => { setError(e instanceof Error ? e.message : 'The request failed. Your details are kept.'); if (e instanceof ApiError)
        setFields(e.fields ?? []); }, []);
    useEffect(() => { let active = true; http.get<Options>('/api/v1/onboarding/options').then(r => { if (active) {
        setOptions(r.data);
        setTenant(r.data.tenantIds[0] ?? '');
    } }).catch(explain); return () => { active = false; }; }, [explain]);
    const list = useCallback(async () => { if (!tenant || !options?.databaseConfigured)
        return; setRegistrationReady(false); try {
        let data: Listed[] | { items: Listed[]; nextCursor?: string };
        try { data = (await http.get<{ items: Listed[]; nextCursor?: string }>('/api/v1/onboarding/application-queue?tenant=' + encodeURIComponent(tenant) + (applicationFilter === 'ALL' ? '' : '&state=' + encodeURIComponent(applicationFilter)))).data; }
        catch (e) { if (!(e instanceof ApiError) || e.status !== 404) throw e; data = (await http.get<Listed[]>('/api/v1/onboarding/applications?tenant=' + encodeURIComponent(tenant))).data; }
        const loaded=Array.isArray(data)?data:data.items;
        if (!options.reviewer) {
            const registration=(await http.get<{openApplication:Listed|null;businessName:string}>('/api/v1/onboarding/registration?tenant='+encodeURIComponent(tenant))).data;
            setResumeApplication(registration.openApplication);setSandboxName(registration.businessName);
            if(registration.openApplication && !loaded.some(a=>a.id===registration.openApplication?.id)) loaded.unshift(registration.openApplication);
        }
        setRegistrationReady(true);setItems(loaded); setApplicationCursor(Array.isArray(data) ? undefined : data.nextCursor); setApplicationPage(0);
    }
    catch (e) {
        explain(e);
    } }, [tenant, explain, applicationFilter, options]);
    useEffect(() => { const timer = setTimeout(() => { void list(); }, 0); return () => clearTimeout(timer); }, [list]);
    useEffect(() => { if (!record || ['DRAFT', 'INFORMATION_REQUIRED'].includes(record.state)) return;
        let active = true;
        http.get<{ configured: boolean; biometricCapture: boolean; reason: string }>('/api/v1/onboarding/providers?tenant=' + encodeURIComponent(tenant)).then(x => { if (active) setProvider(x.data); }).catch(() => { if (active) setProvider({ configured: false, biometricCapture: false, reason: 'Provider sandbox is unavailable. Your application remains saved.' }); });
        return () => { active = false; };
    }, [record, tenant]);
    const editable = record && ['DRAFT', 'INFORMATION_REQUIRED'].includes(record.state) && !options?.reviewer;
    const saveInvalid = useRef(false);
    const save = useCallback(async (targetStep = step, nextProfile = profile, background = false) => { let good = true; const value = structuredClone(nextProfile), applicationId = current.current?.id; const fingerprint = JSON.stringify([value, targetStep]); const perform = async () => { const a = current.current; if (!a || a.id !== applicationId || !['DRAFT', 'INFORMATION_REQUIRED'].includes(a.state) || options?.reviewer || saved.current === fingerprint)
        return; if (!background) setBusy(true); setMessage('Saving…'); const body = { version: a.version, profile: value, step: targetStep }; const fp = JSON.stringify([a.id, body]); const key = pending.current?.fingerprint === fp ? pending.current.key : crypto.randomUUID(); pending.current = { fingerprint: fp, key }; try {
        const x = await request<App>('POST', '/api/v1/onboarding/applications/' + a.id + '/save?tenant=' + encodeURIComponent(tenant), body, undefined, { 'Idempotency-Key': key });
        if (current.current?.id !== a.id)
            return;
        current.current = x.data;
        setRecord(x.data);
        saved.current = fingerprint;
        setSavedFingerprint(fingerprint);
        pending.current = undefined;
        setError('');
        setFields([]);
        saveInvalid.current = false;
        setMessage('All changes saved');
    }
    catch (e) {
        good = false;
        setMessage('Not saved — retry before leaving.');
        explain(e);
        // A field on another step has the wrong format: show the list at the top so the person can find it.
        saveInvalid.current = e instanceof ApiError && e.status === 400 && Boolean(e.fields?.length);
        if (saveInvalid.current && !background) { setValidationVisible(true); requestAnimationFrame(() => heading.current?.focus()); }
    }
    finally {
        if (!background) setBusy(false);
    } }; chain.current = chain.current.then(perform, perform); await chain.current; return good; }, [profile, step, tenant, options?.reviewer, explain]);
    useEffect(() => { if (!editable)
        return; const timer = setTimeout(() => { void save(step, profile, true); }, 1200); return () => clearTimeout(timer); }, [editable, save, step, profile]);
    const dirty = Boolean(record && editable && savedFingerprint !== JSON.stringify([profile, step]));
    useEffect(() => { const guard = (e: BeforeUnloadEvent) => { if (dirty) {
        e.preventDefault();
        e.returnValue = '';
    } }; window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard); }, [dirty]);
    const replace = useCallback((a: App) => { setLocationFirst(false); setLocationQuery(null); setCaptureUrl(''); setHostedConsent(false); setBiometricConsent(false); setHistory([]); setCorrectionIds([]); current.current = a; setRecord(a); setProfile(a.profile); setStep(normalStep(a.step)); saved.current = JSON.stringify([a.profile, a.step]); setSavedFingerprint(saved.current); setConsent({ authority: false, accuracy: false, external: false, test: false }); setSelectedDoc(''); setError(''); setFields([]); setMessage('Your saved progress is ready.'); }, []);
    useEffect(() => {
        if (!applicationId || !tenant || current.current?.id === applicationId) return;
        let active = true;
        http.get<App>('/api/v1/onboarding/applications/' + encodeURIComponent(applicationId) + '?tenant=' + encodeURIComponent(tenant)).then(x => { if (active) { replace(x.data); if (resumeStep && ['DRAFT','INFORMATION_REQUIRED'].includes(x.data.state)) setStep(normalStep(resumeStep)); } }).catch(explain);
        return () => { active = false; };
    }, [applicationId, tenant, resumeStep, replace, explain]);
    useEffect(() => { if (record?.id) onApplicationChange?.(); }, [record?.id, record?.state, onApplicationChange]);
    async function open(id: string) { if (dirty && !await save())
        return; setBusy(true); try {
        replace((await http.get<App>(api('/applications/' + id))).data);
    }
    catch (e) {
        explain(e);
    }
    finally {
        setBusy(false);
    } }
    async function startOver() { if (!resumeApplication || !window.confirm('Start over? This clears the answers in your unfinished registration so you can begin again. Uploaded documents are kept.')) return;
        setBusy(true); try {
        replace((await http.get<App>(api('/applications/' + resumeApplication.id))).data);
        const fresh = blankProfile(); setProfile(fresh); setStep('businessType'); setLocationFirst(true);
        if (await save('businessType', fresh)) setMessage('Started over. Your registration is empty.');
    }
    catch (e) {
        explain(e);
    }
    finally {
        setBusy(false);
    } }
    async function command(action: string, body: Record<string, unknown>, create = false, signal?: AbortSignal) { setBusy(true); setError(''); const id = current.current?.id; const path = '/applications' + (create ? '' : '/' + id + '/' + action); const fp = JSON.stringify([path, body]); const key = pending.current?.fingerprint === fp ? pending.current.key : crypto.randomUUID(); pending.current = { fingerprint: fp, key }; try {
        const x = await request<App>('POST', api(path), body, signal, { 'Idempotency-Key': key });
        pending.current = undefined;
        replace(x.data);
        void list();
        return x.data;
    }
    catch (e) {
        if (e instanceof Error && e.name === 'AbortError') setError('Upload cancelled. Refresh this application to check whether the server saved it before cancellation.'); else explain(e);
        return undefined;
    }
    finally {
        setBusy(false);
    } }
    async function go(target: string) { target = normalStep(target); let unsaved = false; if (editable && !await save(target)) {
        if (!saveInvalid.current) return; unsaved = true; }
        setStep(target);
        setNavigationOpen(false); setSelectedDoc(''); if (!unsaved) { setFields([]); setValidationVisible(false); } requestAnimationFrame(() => heading.current?.focus()); }
    async function continueStep() { if (step === 'businessType' && locationFirst) { setFields([{ path: 'country', message: 'Choose your business location.' }]); setValidationVisible(true); heading.current?.focus(); return; } const missing = issuesForStep(profile, step).filter(issue => (step !== 'public' || issue.path.replace(/^profile\./,'') !== 'support.email') && (step !== 'representative' || !/\.(pan|identityType|identityReference|ownership|roles)$/.test(issue.path))); if (missing.length) { if (step === 'products') { const declarations = document.querySelector<HTMLDetailsElement>('.onboarding-product-additional'); if (declarations) declarations.open = true; } setFields(missing); setValidationVisible(true); heading.current?.focus(); return; } if (step === 'documents' && record?.requirements.some(r => !record.documents.some(d => d.slot === r.key && d.active && d.scan === 'CLEAN' && (!d.expiry || d.expiry > new Date().toISOString().slice(0,10))))) { setError('Add the missing documents and resolve security checks before continuing. Your progress is saved.'); return; } await go(steps[index + 1]?.[0] ?? 'review'); }
    function change(path: string, value: unknown) { setProfile(p => { const next = structuredClone(p); const keys = path.split('.'); let obj = next as unknown as Record<string, unknown>; for (const key of keys.slice(0, -1)) {
        if (!obj[key]) obj[key] = {}; obj = obj[key] as Record<string, unknown>; } obj[keys.at(-1) ?? path] = value; if(path.startsWith('bank.'))next.bank.routingCountry=next.country; return next; }); }
    function val(path: string) { let v: unknown = profile; for (const k of path.split('.'))
        v = (v as Record<string, unknown> | undefined)?.[k]; return v; }
    // Example formats shown inside empty boxes. Fictional TEST values only.
    const examples: Record<string, Record<string, string>> = {
        IN: { pan: 'ABCPV1234D', gstin: '22ABCPV1234D1Z5', registration: profile.entity === 'LLP' ? 'AAA-1234' : profile.entity === 'COMPANY' ? 'U12345MH2020PTC123456' : '', udyam: 'UDYAM-MH-12-1234567', 'bank.ifsc': 'HDFC0001234', 'bank.account': '123456789012', phone: '+919000000000', 'support.phone': '+919000000000', postal: '500001', personPan: 'ABCPV1234D', personPhone: '+919000000000' },
        US: { 'bank.aba': '110000000', 'bank.account': '000123456789', phone: '+12015550123', 'support.phone': '+12015550123', postal: '12345', personPhone: '+12015550123' },
        GB: { registration: '12345678', vatNumber: 'GB123456789', 'bank.sortCode': '108800', 'bank.account': '00012345', phone: '+442071234567', 'support.phone': '+442071234567', postal: 'SW1A 1AA', personPhone: '+447700900123' },
    };
    function example(path: string) { const e = examples[profile.country] ?? {}; const key = path.endsWith('.postal') ? 'postal' : /^people\.\d+\.pan$/.test(path) ? 'personPan' : /^people\.\d+\.phone$/.test(path) ? 'personPhone' : path; return e[key] ? 'Example: ' + e[key] : undefined; }
    // Check one field's format as soon as the person leaves it, instead of waiting for Continue.
    function checkField(path: string) { const value = val(path); const found = String(value ?? '').trim() ? issuesForStep(profile, step).filter(i => i.path === path) : []; setFields(previous => [...previous.filter(x => x.path.replace(/^profile\./, '') !== path), ...found]); }
    function copyValue(path: string) { const text = String(val(path) ?? ''); if (!text || !navigator.clipboard) return; void navigator.clipboard.writeText(text).then(() => { setCopied(path); setTimeout(() => setCopied(c => c === path ? '' : c), 1500); }).catch(() => undefined); }
    function field(path: string, label: string, type = 'text', required = false) { const errs = fields.filter(x => x.path.replace(/^profile\./, '') === path); const hasValue = String(val(path) ?? '') !== ''; return <label className="field" key={path}><span id={path + "-label"}>{label}{required ? <span className="onboarding-required"> *</span> : ' (Optional)'}</span><span className="onboarding-input-wrap"><input className="input" name={"zp-" + path.replace(/\./g, "-")} aria-labelledby={path + "-label"} type={type} placeholder={(path.startsWith('taxIdentifiers.') ? countryTax(profile.country).placeholder : path.endsWith('.title') ? 'CEO, Manager, Partner' : step === 'representative' && path.includes('.address.') ? ({line1:'Address Field 1',line2:'Address Field 2',city:'City',region:'State',postal:'Postal code'}[path.split('.').at(-1) ?? ''] ?? undefined) : undefined)} autoComplete={path.endsWith("email") ? "email" : path.endsWith("phone") ? "tel" : path.endsWith(".name") ? "name" : path.endsWith(".dob") ? "bday" : path === "legalName" ? "organization" : path.endsWith(".line1") ? "address-line1" : path.endsWith(".line2") ? "address-line2" : path.endsWith(".city") ? "address-level2" : path.endsWith(".region") ? "address-level1" : path.endsWith(".postal") ? "postal-code" : path.endsWith("website") ? "url" : "zp-no-autofill"} aria-required={required} aria-invalid={errs.length > 0} aria-describedby={errs.length ? path + '-error' : undefined} value={String(val(path) ?? '')} onChange={e => change(path, e.target.value)} onBlur={() => checkField(path)}/>{hasValue && type !== 'date' && <button type="button" className="onboarding-copy" aria-label={'Copy ' + label} title={copied === path ? 'Copied' : 'Copy'} onClick={e => { e.preventDefault(); copyValue(path); }}>{copied === path ? <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg> : <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>}</button>}</span>{example(path) && <small className="subtle">{example(path)}</small>}{errs.map(x => <small className="onboarding-error" id={path + '-error'} key={x.message}>{x.message}</small>)}</label>; }
    function representativeName(i: number) {
        const person = profile.people[i];
        if (!person) return null;
        // Keep legacy full names intact until the merchant explicitly edits either part.
        const parts = person.nameParts ?? { first: person.name, last: '' };
        function edit(part: 'first' | 'last', value: string) {
            const next = { ...parts, [part]: value };
            setProfile(p => ({ ...p, people: p.people.map((person, index) => index === i ? { ...person, nameParts: next, name: [next.first.trim(), next.last.trim()].filter(Boolean).join(' ') } : person) }));
        }
        const error = fields.find(f => f.path === `people.${i}.name`);
        return <fieldset className="onboarding-name-group"><legend>Representative’s full legal name <span className="onboarding-required">*</span></legend><p className="onboarding-field-help">Enter the representative’s name exactly as it appears on their government ID - not your business’s legal name. Enter your name the same way it appears in government records (like your passport or tax records).</p><input className="input" aria-label="Legal first name" autoComplete="given-name" placeholder="Legal first name" value={parts.first} maxLength={150} aria-required="true" aria-invalid={Boolean(error)} onChange={e => edit('first', e.target.value)}/><input className="input" aria-label="Legal last name" autoComplete="family-name" placeholder="Legal last name" value={parts.last} maxLength={150} onChange={e => edit('last', e.target.value)}/>{error && <p role="alert" className="onboarding-error">{error.message}</p>}</fieldset>;
    }
    /** A dropdown with the same label, required marker and error text as field(). */
    function selectField(path: string, label: string, options: [string, string][], required = false) { const errs = fields.filter(x => x.path.replace(/^profile\./, '') === path); return <label className="field" key={path}><span id={path + "-label"}>{label}{required ? <span className="onboarding-required"> *</span> : ' (Optional)'}</span><select className="select" name={path} aria-labelledby={path + "-label"} aria-required={required} aria-invalid={errs.length > 0} aria-describedby={errs.length ? path + '-error' : undefined} value={String(val(path) ?? '')} onChange={e => change(path, e.target.value || undefined)}><option value="">Choose…</option>{String(val(path) ?? '') !== '' && !options.some(([v]) => v === String(val(path))) ? <option value={String(val(path))}>{String(val(path))}</option> : null}{options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select>{errs.map(x => <small className="onboarding-error" id={path + '-error'} key={x.message}>{x.message}</small>)}</label>; }
    const usStates = (subdivisions.US ?? []).map(s => [s, s] as [string, string]);
    const indiaStates = (subdivisions.IN ?? []).map(s => [s, s] as [string, string]);
    function addr(prefix: string) { const us = profile.country === 'US'; return <div className="onboarding-fields">{field(prefix + '.line1', 'Address line 1', 'text', true)}{field(prefix + '.line2', 'Address line 2')}{field(prefix + '.city', 'City', 'text', true)}{us ? selectField(prefix + '.region', 'State', usStates, true) : profile.country === 'IN' ? selectField(prefix + '.region', 'State or union territory', indiaStates, true) : profile.country === 'GB' ? field(prefix + '.region', 'County') : field(prefix + '.region', 'State', 'text', true)}{field(prefix + '.postal', profile.country === 'IN' ? 'PIN code' : us ? 'ZIP code' : profile.country === 'GB' ? 'Postcode' : 'Postal code', 'text', true)}</div>; }
    useEffect(() => {
        if (step !== 'security' || !tenant || !record?.id) return;
        let active = true;
        http.get<Security>('/api/v1/onboarding/security?tenant=' + encodeURIComponent(tenant)).then(result => { if (active) setSecurity(result.data); }).catch(error => { if (active) { setSecurity(undefined); explain(error); } });
        return () => { active = false; };
    }, [step, tenant, record?.id, explain]);
    useEffect(() => {
        if (!enrolling) return;
        const timer = window.setInterval(() => {
            const popup = securityWindow.current;
            let finished = !popup || popup.closed;
            try { if (popup && !popup.closed && popup.location.origin === window.location.origin && new URL(popup.location.href).searchParams.has('security_enrollment')) { popup.close(); finished = true; } } catch { /* Provider window is intentionally cross-origin. */ }
            if (finished) {
                window.clearInterval(timer); securityWindow.current = null; setEnrolling(false);
                http.get<Security>('/api/v1/onboarding/security?tenant=' + encodeURIComponent(tenant)).then(result => setSecurity(result.data)).catch(error => { setSecurity(undefined); explain(error); });
            }
        }, 750);
        return () => window.clearInterval(timer);
    }, [enrolling, tenant, explain]);
    useEffect(() => () => { securityWindow.current?.close(); }, []);
    const [backupCode,setBackupCode]=useState<string>();
    const [recovering,setRecovering]=useState(false);
    const [passkeyDialog,setPasskeyDialog]=useState<'waiting'|'name'|'replace'|'complete'>();
    const nameRequest=useRef<{resolve:(name:string)=>void;reject:(error:Error)=>void}|undefined>(undefined);
    const [passkeyOutcome,setPasskeyOutcome]=useState<'created'|'verified'>('created');
    async function setupBackupCode(){setBusy(true);setError('');try{
        const {data}=await http.post<{options:Parameters<typeof startAuthentication>[0]['optionsJSON']}>('/auth/passkeys/options',{kind:'authenticate'});
        const response=await startAuthentication({optionsJSON:data.options});await http.post('/auth/passkeys/verify',{response});
        const result=await http.post<{code?:string}>('/auth/passkeys/recovery-code',{});
        if(result.data.code)setBackupCode(result.data.code);else if(window.confirm('Replace your existing backup code? The old code will stop working.')){const replacement=await http.post<{code:string}>('/auth/passkeys/recovery-code',{replace:true});setBackupCode(replacement.data.code);}
    }catch(e){explain(e);}finally{setBusy(false);}}
    async function enrollSecurity(method: string) {
        if (method === 'passkey') {
            setBusy(true); setError('');
            try {
                if (!await save()) return;
                setPasskeyDialog('waiting');
                const outcome=await createOrVerifyPasskey(()=>new Promise<string>((resolve,reject)=>{nameRequest.current={resolve,reject};setPasskeyDialog('name');}));
                setPasskeyOutcome(outcome);setPasskeyDialog(undefined);
                const notice=outcome==='created'?'Passkey added':'Existing passkey verified';
                setMessage(notice); await refreshSecurity();
                try{const backup=await http.post<{code?:string}>('/auth/passkeys/recovery-code',{});if(backup.data.code)setBackupCode(backup.data.code);else setPasskeyDialog('replace');}catch{setMessage(notice+'. Backup code setup is unavailable; keep another sign-in method.');}
            } catch(error) { setPasskeyDialog(undefined); if(error instanceof Error && error.name === 'NotAllowedError') setError('Passkey creation was cancelled. Try again when you are ready.'); else explain(error); }
            finally { setBusy(false); } return;
        }

        // Open during the click gesture so browsers do not block it after the API call.
        const popup = window.open('about:blank', 'zoiko-account-security', 'popup,width=520,height=720');
        if (!popup) { setError('Allow the account security popup, then try again.'); return; }
        securityWindow.current = popup; setEnrolling(true); setBusy(true);
        try {
            if (!await save()) { popup.close(); return; }
            const result = await http.post<{url:string}>('/auth/security/enroll', {method, applicationId:current.current?.id});
            if (!popup.closed) popup.location.replace(result.data.url);
        } catch (error) { popup.close(); explain(error); } finally { setBusy(false); }
    }
    async function refreshSecurity() { setSecurity(undefined); setBusy(true); try {
        setSecurity((await http.get<Security>(api('/security'))).data);
    }
    catch (e) {
        explain(e);
    }
    finally {
        setBusy(false);
    } }
    const active = record?.requirements.find(r => r.key === selectedDoc);
    const doc = record?.documents.find(d => d.active && d.slot === selectedDoc);
    const status = (d: Doc | undefined) => !d ? 'Missing' : d.expiry && d.expiry <= new Date().toISOString().slice(0, 10) ? 'Action Required' : d.scan === 'INFECTED' || d.scan === 'UNAVAILABLE' || record?.corrections?.includes(d.id) ? 'Action Required' : record?.state === 'APPROVED' ? 'Accepted' : record?.state === 'DRAFT' || record?.state === 'INFORMATION_REQUIRED' ? 'Uploaded' : 'Under Review';
    async function upload(file: File) { if (!record || !active)
        return; if (!testMedia) {
        setError('Confirm that this is approved fictional test evidence.');
        return;
    } if (!['application/pdf', 'image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > 2097152) {
        setError('Choose PDF, PNG or JPEG, up to 2 MB.');
        return;
    } if (!await save())
        return; const bytes = new Uint8Array(await file.arrayBuffer()); let raw = ''; for (const b of bytes)
        raw += String.fromCharCode(b); uploadController.current = new AbortController(); setUploading(true); const result = await command('upload', { version: current.current?.version, slot: active.key, type: docType, mime: file.type, filename: file.name, content: btoa(raw), issued, expiry, testDataOnly: true }, false, uploadController.current.signal); setUploading(false); uploadController.current = undefined; if (result)
        setSelectedDoc(''); }
    function documents() { return <section className="onboarding-documents"><h3>Required documents</h3><p>PDF, PNG or JPEG · Up to 2 MB each.</p><details><summary>Help</summary><p>Use complete, readable fictional test documents. Unmasked Aadhaar is not accepted. PAN only accepts PAN cards. Uploading does not establish authenticity. Existing evidence remains saved.</p></details>{!active ? <ul className="onboarding-checklist">{record?.requirements.map(r => { const d = record.documents.find(d => d.active && d.slot === r.key); return <li key={r.key}><button type="button" onClick={() => { setSelectedDoc(r.key); setDocType(r.types[0] ?? ''); setIssued(''); setExpiry(''); setTestMedia(false); }}><span>{r.name}{d && <small>{d.filename}</small>}</span><span>{status(d)} ›</span></button></li>; })}</ul> : <div className="onboarding-dropzone" role="group" aria-label="Document upload area" onDragOver={e => { e.preventDefault(); }} onDrop={e => { e.preventDefault(); if (!editable || busy) return; if (e.dataTransfer.files.length !== 1) { setError('Choose one document at a time.'); return; } const file = e.dataTransfer.files[0]; if (file) void upload(file); }}><Card title={active.name}><p>{active.types.map(t => labels[t] ?? t).join(' or ')}. Use a clear, complete copy.</p><button className="btn" onClick={() => setSelectedDoc('')}>All documents</button><label className="field">Document type<select className="select" aria-label="Document type" value={docType} onChange={e => setDocType(e.target.value)}>{active.types.map(t => <option key={t} value={t}>{labels[t] ?? t}</option>)}</select></label>{active.key.startsWith('IDENTITY:') && ['PASSPORT', 'DRIVING_LICENSE'].includes(docType) && <label className="field">Printed expiry *<input className="input" type="date" value={expiry} onChange={e => setExpiry(e.target.value)}/></label>}{active.key.startsWith('ADDRESS:') && active.subject !== 'business' && docType === 'UTILITY_BILL' && <label className="field">Issue date *<input className="input" type="date" value={issued} onChange={e => setIssued(e.target.value)}/></label>}<label><input type="checkbox" checked={testMedia} onChange={e => setTestMedia(e.target.checked)}/> This is approved fictional sandbox evidence, without unmasked Aadhaar.</label><p className="subtle">Choose a file or drop it here.</p>{uploading && <div role="status"><progress aria-label="Uploading document"/></div>}<label className="onboarding-upload btn btn-primary">{doc ? 'Replace document' : 'Upload Document'}<input aria-label={doc ? 'Replace document' : 'Upload Document'} type="file" accept=".pdf,.png,.jpg,.jpeg" disabled={busy || !editable || !testMedia} onChange={e => { const f = e.target.files?.[0]; if (f)
        void upload(f); e.target.value = ''; }}/></label>{doc && doc.scan === 'UNAVAILABLE' && editable && <button type="button" className="btn" onClick={() => void command('rescan', { version: record?.version, document: doc.id })}>Retry security scan</button>}{doc && doc.scan === 'CLEAN' && <button type="button" className="btn" onClick={() => void http.get<{
        mime: string;
        content: string;
    }>(api('/applications/' + record?.id + '/documents/' + doc.id)).then(x => { const bytes = Uint8Array.from(atob(x.data.content), c => c.charCodeAt(0)); const url = URL.createObjectURL(new Blob([bytes], { type: x.data.mime })); const link = document.createElement('a'); link.href = url; link.download = doc.filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }).catch(explain)}>Download for review</button>}{doc && <p>{status(doc)} · {doc.filename}{doc.scan === 'UNAVAILABLE' ? ' · Security scanner unavailable; submission stays blocked.' : ''}</p>}{active.reuseCandidates?.map(d => <button className="btn" key={d.id} disabled={busy || !editable} onClick={() => { if (d.addressConfirmation && !window.confirm('Does this document show the current address declared for this person?'))
        return; void command('reuse', { version: record?.version, slot: active.key, source: d.id, currentAddressMatches: d.addressConfirmation }); }}>Reuse {d.filename}</button>)}</Card></div>}</section>; }
    async function startHosted() {
        if (!record) return; setBusy(true); setError('');
        try {
            const result = await request<{ url?: string; state: string }>('POST', api('/applications/' + record.id + '/hosted'), { version: record.version, subject: hostedSubject, hostedConsent, biometricConsent, testDataOnly: true }, undefined, { 'Idempotency-Key': crypto.randomUUID() });
            await open(record.id); setCaptureUrl(result.data.url ?? ''); setMessage(result.data.url ? 'Continue on the verification provider’s secure page.' : 'The provider request needs recovery. Your application remains saved.');
        } catch (e) { explain(e); } finally { setBusy(false); }
    }
    function hosted() { return <section aria-label="Provider verification"><h3>Identity and business checks</h3><p>{provider?.reason ?? 'Checking provider availability…'}</p>{provider?.configured && !options?.reviewer && ['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(record?.state ?? '') && <><label className="field">Who needs verification?<select className="select" value={hostedSubject} onChange={e => setHostedSubject(e.target.value)}><option value="business">Business</option>{record?.profile.people.map(p => <option key={p.id} value={p.id}>{p.name || 'Account representative'}</option>)}</select></label><label className="field"><span><input type="checkbox" checked={hostedConsent} onChange={e => setHostedConsent(e.target.checked)}/> I consent to this authorised hosted sandbox session using approved fictional test details.</span></label>{provider.biometricCapture && <label className="field"><span><input type="checkbox" checked={biometricConsent} onChange={e => setBiometricConsent(e.target.checked)}/> I separately consent to provider-hosted identity images and biometric test capture. No real person’s media will be used.</span></label>}<button className="btn btn-primary" disabled={busy || !hostedConsent || provider.biometricCapture && !biometricConsent} onClick={() => void startHosted()}>Start secure verification</button></>}{captureUrl && <a className="btn btn-primary" href={captureUrl} target="_blank" rel="noopener noreferrer">Continue secure verification</a>}{record?.hostedSessions?.map(session => <div className="onboarding-summary" key={session.id}><span>{session.subject === 'business' ? 'Business' : record.profile.people.find(p => p.id === session.subject)?.name || 'Person'} · {session.state.replaceAll('_', ' ')}</span><button className="btn" disabled={busy} onClick={async () => { setBusy(true); try { const x = await request<App>('POST', api('/applications/' + record.id + '/hosted/' + session.id + '/refresh'), {}); replace(x.data); } catch (e) { explain(e); } finally { setBusy(false); } }}>Refresh verification</button></div>)}<p className="subtle">Hosted completion is not merchant approval. Missing checks and independent review still apply.</p></section>; }
    function stepStatus(key: string) {
        if (key === step) return 'Current';
        if (['fraud', 'taxExtra', 'climate'].includes(key)) return 'Optional · unavailable';
        if (key === 'security') return security?.confirmed ? 'Complete' : 'Pending';
        if (key === 'documents') return record && record.requirements.length > 0 && record.requirements.every(r => record.documents.some(d => d.active && d.slot === r.key && d.scan === 'CLEAN' && (!d.expiry || d.expiry > new Date().toISOString().slice(0,10)))) ? 'Evidence ready' : 'Evidence needed';
        if (key === 'review') return record?.state === 'DRAFT' ? 'Not submitted' : record?.state.replaceAll('_', ' ') ?? 'Not started';
        if (dirty) return 'Unsaved';
        if (key === 'businessType') return profile.businessStructure || profile.legalName.trim() ? 'Details saved' : 'Incomplete';
        if (!supportsVerification(profile)) return 'Incomplete';
        return issuesForStep(profile, key, true).length ? 'Incomplete' : 'Details saved';
    }
    const filteredApplications = items.filter(a => (applicationFilter === 'ALL' || a.state === applicationFilter) && ((a.legalName || a.draftName || sandboxName) + ' ' + a.id).toLowerCase().includes(applicationSearch.toLowerCase()));
    const evidenceReady = Boolean(record && record.requirements.every(r => record.documents.some(d => d.active && d.slot === r.key && d.scan === 'CLEAN' && (!d.expiry || d.expiry > new Date().toISOString().slice(0,10)) && !record.corrections?.includes(d.id))));
    const index = steps.findIndex(s => s[0] === step);
    const reviewer = options?.reviewer;
    const people = profile.people;
    const ukStructures = [
        {value:'UK_LTD',entity:'COMPANY',name:'Private limited company (Ltd)',description:'Registered at Companies House; name ends in “Ltd” or “Limited”'},
        {value:'UK_PLC',entity:'COMPANY',name:'Public limited company (PLC)',description:'Can offer shares to the public; name ends in “PLC”'},
        {value:'PARTNERSHIP',entity:'PARTNERSHIP',name:'Partnership',description:'Two or more partners who share the business'},
        {value:'UK_LLP',entity:'LLP',name:'Limited liability partnership (LLP)',description:'Registered at Companies House; name ends in “LLP”'}
    ] as const;
    const usStructures = [
        {value:'SINGLE_MEMBER_LLC',entity:'COMPANY',name:'Single-member LLC',description:'Owned by one person and legal business name includes “LLC”'},
        {value:'MULTI_MEMBER_LLC',entity:'COMPANY',name:'Multi-member LLC',description:'Multiple owners and legal business name includes “LLC”'},
        {value:'PARTNERSHIP',entity:'PARTNERSHIP',name:'Partnership',description:'Legal business name may include “LP” or “LLP”'},
        {value:'PRIVATE_CORPORATION',entity:'COMPANY',name:'Private corporation',description:'Legal business name may include “INC”, “CORP”, or “CO”'}
    ] as const;
    const indiaStructures = [
        {value:'IN_PRIVATE_LIMITED',entity:'COMPANY',name:'Private limited company',description:'Registered with MCA; name ends in “Private Limited” or “Pvt Ltd”'},
        {value:'IN_PUBLIC_LIMITED',entity:'COMPANY',name:'Public limited company',description:'Registered with MCA; name ends in “Limited”'},
        {value:'IN_OPC',entity:'COMPANY',name:'One person company (OPC)',description:'A company with a single member; name includes “(OPC)”'},
        {value:'IN_LLP',entity:'LLP',name:'Limited liability partnership (LLP)',description:'Registered with MCA; has an LLPIN'},
        {value:'PARTNERSHIP',entity:'PARTNERSHIP',name:'Partnership firm',description:'Two or more partners under a partnership deed'},
        {value:'IN_SOLE_PROPRIETOR',entity:'SOLE_PROPRIETOR',name:'Sole proprietorship',description:'Owned and run by one person under their PAN'}
    ] as const;
    const uk = profile.country === 'GB';
    const india = profile.country === 'IN';
    const structureOptions: readonly { value: NonNullable<Profile['businessStructure']>; entity: Profile['entity']; name: string; description: string }[] = uk ? ukStructures : india ? indiaStructures : usStructures;
    const selectedStructure = profile.businessStructure ?? (profile.entity === 'COMPANY' ? (uk ? 'UK_LTD' : india ? 'IN_PRIVATE_LIMITED' : 'PRIVATE_CORPORATION') : profile.entity === 'PARTNERSHIP' ? 'PARTNERSHIP' : uk && profile.entity === 'LLP' ? 'UK_LLP' : india && profile.entity === 'LLP' ? 'IN_LLP' : india && profile.entity === 'SOLE_PROPRIETOR' ? 'IN_SOLE_PROPRIETOR' : '');
    const businessStructureCards = () => (<div className="onboarding-types">{structureOptions.map(item => <button type="button" className={'btn ' + (selectedStructure === item.value ? 'selected' : '')} key={item.value} aria-label={item.name} aria-pressed={selectedStructure === item.value} onClick={() => { if (selectedStructure !== item.value && window.confirm('Changing legal structure recalculates documents. Existing evidence stays in history. Continue?')) setProfile(p => ({...p,entity:item.entity,businessStructure:item.value})); }}><strong>{item.name}</strong><small>{item.description}</small></button>)}</div>);

 return <div className="onboarding-shell"><header className="onboarding-header"><img src="/brand/logo.svg" alt="Zoiko Pay" width="150" height="48" /><span className="onboarding-environment">TEST · Business registration</span><Link to="/" aria-label="Save and exit onboarding" onClick={e => { if (onExit) { e.preventDefault(); void save().then(ok => { if (ok) onExit(); }); return; } if (dirty) {
        e.preventDefault();
        void save().then(ok => { if (ok)
            window.location.assign('/'); });
    } }}>Save and exit <span aria-hidden="true">×</span></Link></header>{error && <p className="banner onboarding-error" role="alert">{error}</p>}<p role="status" className="subtle">{dirty ? 'Changes pending…' : message}</p>{uploading && <button type="button" className="btn" onClick={() => uploadController.current?.abort()}>Cancel upload</button>}{!record ? <Card title={reviewer ? "Business applications" : items.length ? "Continue your business registration" : "Register your business"}><p>Your account is ready. Add your business details, upload the required documents, then submit for review.</p>{reviewer && <label className="field">Tenant<input className="input" value={tenant} onChange={e => setTenant(e.target.value)}/></label>}{options && !options.databaseConfigured && <p role="status">Business registration is temporarily unavailable. Your login account is ready. Please try again later or contact support.</p>}<div className="row"><button className="btn btn-primary" disabled={busy || !registrationReady || !tenant || !options?.databaseConfigured || reviewer} onClick={() => { if(resumeApplication) void open(resumeApplication.id); else void command('create', { profile: blankProfile() }, true).then(a => { if (a) setLocationFirst(true); }); }}>{resumeApplication?'Continue registration':'Register your business'}</button>{resumeApplication && !reviewer && <button type="button" className="btn" disabled={busy || !registrationReady} onClick={() => void startOver()}>Start over</button>}</div>{(reviewer || items.length > 0) && <>{reviewer && <><label className="field">Search loaded applications<input className="input" value={applicationSearch} onChange={e => { setApplicationSearch(e.target.value); setApplicationPage(0); }}/></label><label className="field">Application status<select className="select" value={applicationFilter} onChange={e => { setApplicationFilter(e.target.value); setApplicationPage(0); }}>{['ALL','DRAFT','VERIFICATION_PENDING','INFORMATION_REQUIRED','UNDER_REVIEW','APPROVED','REJECTED','SUSPENDED'].map(x => <option key={x} value={x}>{x.replaceAll('_',' ')}</option>)}</select></label></>}<ul>{filteredApplications.slice(applicationPage * 10, applicationPage * 10 + 10).map(a => <li key={a.id}><button className="btn" disabled={busy} onClick={() => void open(a.id)}>{a.legalName || a.draftName || sandboxName || 'Untitled draft'} · {a.state.replaceAll('_', ' ')}</button></li>)}</ul>{reviewer && <div className="row"><button className="btn" disabled={applicationPage === 0} onClick={() => setApplicationPage(x => x - 1)}>Previous applications</button><span>{filteredApplications.length} saved applications in this result</span><button className="btn" disabled={(applicationPage + 1) * 10 >= filteredApplications.length} onClick={() => setApplicationPage(x => x + 1)}>Next applications</button>{applicationCursor && <button className="btn" disabled={busy} onClick={async () => { setBusy(true); try { const x = await http.get<{ items: Listed[]; nextCursor?: string }>(api('/application-queue?cursor=' + encodeURIComponent(applicationCursor) + (applicationFilter === 'ALL' ? '' : '&state=' + encodeURIComponent(applicationFilter)))); setItems(old => [...new Map([...old, ...x.data.items].map(a => [a.id, a])).values()]); setApplicationCursor(x.data.nextCursor); } catch (e) { explain(e); } finally { setBusy(false); } }}>Load more applications</button>}</div>}</>}</Card> : reviewer ? <Card title="Compliance review"><h2>{record.profile.legalName}</h2><p>{record.state.replaceAll('_', ' ')} · version {record.version}</p>{documents()}<fieldset><legend>Documents needing correction</legend>{record.documents.filter(d => d.active).map(d => <label className="field" key={d.id}><span><input type="checkbox" checked={correctionIds.includes(d.id)} onChange={e => setCorrectionIds(e.target.checked ? [...correctionIds, d.id] : correctionIds.filter(id => id !== d.id))}/>{d.filename}</span></label>)}</fieldset>{hosted()}<p>Reviewer assignment: {record.reviewAssignment?.actor ?? 'Unassigned'}</p>{record.escalation && <p>Escalation: {record.escalation.resolvedBy ? 'Resolved' : 'Open'} · {record.escalation.reason}</p>}<h3>Verification results</h3>{record.checks.map((c, i) => <p key={i}>{c.kind} · {c.state} · {c.source} · {c.reason}</p>)}<label className="field">Decision reason<textarea className="input" value={reason} onChange={e => setReason(e.target.value)}/></label><div className="row">{['claim', 'request_information', 'note', 'escalate', 'resolve_escalation', 'recommend', 'approve', 'reject', 'suspend'].map(action => <button className="btn" disabled={busy || reason.trim().length < 10} key={action} onClick={() => void command('review', { version: record.version, decision: action, reason, documents: correctionIds })}>{action.replaceAll('_', ' ')}</button>)}</div><button className="btn" onClick={() => void http.get<Record<string, unknown>[]>(api('/applications/' + record.id + '/history'+(history.length?'?after='+String(history.at(-1)?.id??0):''))).then(x => setHistory(previous=>[...new Map([...previous,...x.data].map(e=>[String(e.id),e])).values()])).catch(explain)}>{history.length?'Load more history':'Load audit history'}</button>{history.map((e, i) => <p key={i}>{String(e.event)} · {String(e.at)}</p>)}{record.decisions.map((d, i) => <p key={i}>{d.action} · {d.reason} · {d.at}</p>)}</Card> : !editable ? <Card title={record.state === 'VERIFICATION_PENDING' ? 'Your application is awaiting verification' : record.state.replaceAll('_', ' ')}><p>Application {record.id}</p>{record.notifications?.filter(n => !n.readAt).map(n => <p className="banner" role="status" key={n.id}>{n.message}<button className="btn" disabled={busy} onClick={() => void command('notification_read', { version: record.version, notification: n.id })}>Dismiss notification</button></p>)}<p>{record.information ?? (record.checks.some(c => c.state === 'UNAVAILABLE') ? 'Authorised verification services are not connected. Your documents are saved; approval and payments remain restricted.' : 'An independent reviewer will check your application.')}</p><p>Submitted {record.submitted ?? 'Not submitted'}</p>{hosted()}<section aria-label="Payment account activation"><h3>Payment account activation</h3><p>{record.paymentEligibility?.reason ?? 'Payments and settlement remain restricted until verification and separate activation are complete.'}</p><ul>{record.paymentEligibility?.capabilities.map(c => <li key={c.capability}>{({CARD_PAYMENTS:'Card payments',WEB_CHECKOUT:'Website checkout',CROSS_BORDER:'Cross-border payments'})[c.capability] ?? c.capability} · {c.decision.replaceAll('_',' ')} · {c.activation}</li>)}</ul><p className="subtle">TEST only. No live payments, payouts or Treasury are activated.</p></section><button className="btn" onClick={() => void open(record.id)}>Refresh status</button><Link className="btn" to="/">Return to Dashboard</Link></Card> : <div className="onboarding-layout"><nav aria-label="Registration progress" className={navigationOpen?'is-open':''}><button type="button" className="onboarding-mobile-toggle" aria-expanded={navigationOpen} onClick={()=>setNavigationOpen(!navigationOpen)}>Steps · {title(step)}</button>{stages.map((stage) => <section className="onboarding-stage" key={stage.title}><details open={stage.steps.some(s => s[0] === step)}><summary>{stage.title}</summary>{(stage.title === 'Verify your business' ? sidebarSteps : stage.steps).map(([key, label]) => <div className="onboarding-nav-item" data-active={sidebarKey(step) === key} data-complete={['Details saved', 'Complete', 'Evidence ready'].includes(stepStatus(key ?? ''))} key={key}><button type="button" aria-label={label} aria-describedby={'onboarding-nav-' + key} aria-current={sidebarKey(step) === key ? 'step' : undefined} disabled={busy} onClick={() => void go(key ?? 'businessType')}>{label}</button><small className="onboarding-step-status" id={'onboarding-nav-' + key}>{stepStatus(key ?? '')}</small></div>)}</details></section>)}</nav><main id="registration-main" className={"onboarding-form" + (step === "review" ? " onboarding-review" : "") + (step === "products" ? " onboarding-products" : "") + (step === "public" ? " onboarding-public" : "") + (step === "descriptor" ? " onboarding-descriptor" : "") + (step === "security" ? " onboarding-security" : "") + (["businessType", "businessStructure"].includes(step) ? " onboarding-business-selection" : "") + (["representative","owners"].includes(step) ? " onboarding-representative" : "")}><p className="onboarding-kicker">Step {index + 1} of {steps.length}</p><h1 ref={heading} tabIndex={-1}>{referenceHeadings[step] ?? title(step)}</h1>{referenceDescriptions[step] && <p className="onboarding-introduction">{step === 'tax' && profile.country !== 'IN' ? 'Provide the tax information shown on your business records.' : referenceDescriptions[step]}{step === 'business' && <> <span>Terms of Service</span>.</>}{step === "businessType" && <> <a href="#business-type-help">Learn about business types</a></>}</p>}<p className="subtle">Use fictional test details. <span className="onboarding-required">*</span> Required · Other fields are optional.</p>{validationVisible && fields.length > 0 && <div role="alert" className="onboarding-validation"><strong>Complete these details to continue</strong><ul>{fields.map(f => { const path = f.path.replace(/^profile\./, ''); const where = steps.find(([key]) => key !== step && issuesForStep(profile, key ?? '').some(i => i.path === path)); return <li key={f.path}>{f.message}{where && <> <button type="button" className="btn" onClick={() => void go(where[0] ?? step)}>Fix in {where[1]}</button></>}</li>; })}</ul></div>}{passkeyDialog&&<PasskeyFlowDialog stage={passkeyDialog} existing={passkeyOutcome==='verified'} busy={busy} onReplace={()=>{setBusy(true);setError('');void http.post<{code:string}>('/auth/passkeys/recovery-code',{replace:true}).then(result=>{setPasskeyDialog(undefined);setBackupCode(result.data.code);}).catch(explain).finally(()=>setBusy(false));}} onSave={name=>{nameRequest.current?.resolve(name);nameRequest.current=undefined;setPasskeyDialog('waiting');}} onClose={()=>{if(nameRequest.current){nameRequest.current.reject(new DOMException('Cancelled','NotAllowedError'));nameRequest.current=undefined;}setPasskeyDialog(undefined);}}/>}<fieldset disabled={busy}>
 {step === 'businessType' && <><label className="field">Business location<input className="input" list="business-location-options" autoComplete="off" placeholder="Type or choose your business location" value={locationQuery ?? (locationFirst ? '' : countryCatalogue.find(c => c.code === profile.country)?.label ?? profile.country)} onFocus={e => e.currentTarget.select()} onChange={e => { const typed = e.target.value; const wanted = typed.trim().toLowerCase(); const match = countryCatalogue.find(c => c.label.toLowerCase() === wanted || c.code.toLowerCase() === wanted); if (match) { setLocationQuery(null); setLocationFirst(false); change('country', match.code); } else setLocationQuery(typed); }} onBlur={() => setLocationQuery(null)}/></label><datalist id="business-location-options">{countryCatalogue.map(c => <option key={c.code} value={c.label}/>)}</datalist>{locationQuery !== null && locationQuery.trim() !== '' && !countryCatalogue.some(c => c.label.toLowerCase().includes(locationQuery.trim().toLowerCase())) && <p className="subtle" role="status">No country matches “{locationQuery.trim()}”.</p>}{locationFirst ? <p className="subtle">Choose your business location to see the business types for that country.</p> : <>{!supportsVerification(profile) && <p role="status">You can save and continue this draft. Submission is unavailable for this country or business structure until its verification policy and provider access are configured.</p>}<h3>Business type</h3><div className="onboarding-types">{[{ label: 'Unregistered business', entities: ['INDIVIDUAL','SOLE_PROPRIETOR'], initial: 'SOLE_PROPRIETOR' }, { label: 'Registered business', entities: ['PARTNERSHIP','LLP','COMPANY'], initial: 'COMPANY' }].map(group => <button type="button" className={'btn ' + (group.entities.includes(profile.entity) ? 'selected' : '')} aria-pressed={group.entities.includes(profile.entity)} aria-label={group.label} key={group.label} onClick={() => { if (!group.entities.includes(profile.entity) && window.confirm('Changing business type recalculates documents. Existing evidence stays in history. Continue?')) setProfile(p => { const next = {...p,entity:group.initial as Profile['entity']}; delete next.businessStructure; return next; }); }}><strong>{group.label}</strong><small>{group.initial === 'SOLE_PROPRIETOR' ? 'A sole proprietorship owned by one person.' : group.initial === 'COMPANY' ? (profile.country === 'US' ? 'LLC, partnership or corporation.' : profile.country === 'GB' ? 'Ltd, PLC, LLP or partnership.' : 'Partnership, LLP or private limited company.') : 'A business operated through a trust.'}</small></button>)}<button type="button" className="btn" disabled title="Not supported by the current country policy"><strong>Nonprofit organization</strong><small>{profile.country === 'US' ? 'Tax-exempt organization with 501(c)(3) status' : profile.country === 'GB' ? 'Registered charity or community interest company' : profile.country === 'IN' ? 'Section 8 company, trust or society' : 'Registered nonprofit or charity'}</small></button><button type="button" className="btn" disabled title="Not supported by the current country policy"><strong>Government entity</strong><small>Federal, state or local government organisation</small></button></div><section className="onboarding-inline-structure" aria-label="Business structure"><h2>Business structure</h2><p className="subtle">Use fictional test details. * Required · Other fields are optional.</p><p>Choose the legal structure shown on your business records.</p>{businessStructureCards()}{profile.country === 'IN' && ['SINGLE_MEMBER_LLC','MULTI_MEMBER_LLC'].includes(profile.businessStructure ?? '') && <p role="status">Saved as a draft selection. LLC verification is not supported by the current India policy.</p>}</section><details id="business-type-help" className="onboarding-business-help"><summary>Help</summary><p>Choose the legal structure shown on your business records. Other countries require an approved local policy and provider integration. Nonprofit and government registration are unavailable under the current policy.</p></details></>}</>}

 {step === 'tax' && <><div className="onboarding-summary onboarding-tax-structure"><span><strong>Business structure</strong><br/>{structureOptions.find(item => item.value === selectedStructure)?.name ?? labels[profile.entity]}</span><button type="button" className="btn" onClick={() => void go('businessStructure')}>Edit</button></div>{profile.country === 'IN' ? <><div className="onboarding-tax-field">{field('pan', 'PAN', 'text', true)}<p className="subtle">Enter the PAN shown on your business records.</p></div><div className="onboarding-tax-field">{field('legalName', 'Legal business name', 'text', true)}<p className="subtle">Make sure you use the same capitalization and punctuation shown on your tax documents.</p></div><label><input type="checkbox" checked={profile.gstApplies} onChange={e => change('gstApplies', e.target.checked)}/> GST applies to this business</label>{profile.gstApplies && field('gstin', 'GSTIN', 'text', true)}{profile.entity!=='INDIVIDUAL' && field('registration', profile.entity==='COMPANY' ? 'Corporate Identification Number (CIN)' : profile.entity==='LLP' ? 'LLP Identification Number (LLPIN)' : 'Business registration reference', 'text', profile.entity!=='SOLE_PROPRIETOR')}{profile.entity==='COMPANY' && <p className="subtle">21 characters, for example U12345MH2020PTC123456, from your Certificate of Incorporation.</p>}{profile.entity==='LLP' && <p className="subtle">For example AAA-1234, from your LLP Certificate of Incorporation.</p>}{field('udyam', 'Udyam registration number')}<p className="subtle">Only if the business is registered as an MSME, for example UDYAM-MH-12-1234567.</p><p className="subtle">We will verify these details after submission.</p></> : <><div className="onboarding-tax-field">{field('taxIdentifiers.' + profile.country, countryTax(profile.country).label, 'text', profile.country === 'GB' || profile.country === 'US' && !['INDIVIDUAL','SOLE_PROPRIETOR'].includes(profile.entity))}{!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(profile.entity) && field('registration', profile.country === 'GB' ? 'Company Registration Number (CRN)' : 'Business registration number', 'text', profile.country === 'GB' && ['COMPANY','LLP'].includes(profile.entity))}{profile.country === 'GB' && <>{field('vatNumber', 'VAT number')}<p className="subtle">Only if the business is VAT-registered, for example GB123456789.</p></>}<p className="subtle">{countryTax(profile.country).help} {countryTax(profile.country).source && <a href={countryTax(profile.country).source} target="_blank" rel="noreferrer">View support article</a>}</p></div><div className="onboarding-tax-field">{field('legalName', 'Legal business name', 'text', true)}<p className="subtle">{profile.country === 'US' ? 'Make sure you use the same capitalisation and punctuation that’s on your IRS-issued documents.' : 'Use the legal business name shown on your tax documents.'}</p></div>{profile.country === 'US' && (['INDIVIDUAL','SOLE_PROPRIETOR'].includes(profile.entity) ? <p className="subtle">No EIN? A sole proprietor can give the last 4 digits of their Social Security number in Account representative instead.</p> : <div className="onboarding-tax-field">{selectField('stateOfFormation', 'State of incorporation or organization', usStates, true)}<p className="subtle">The state shown on your Articles of incorporation or organization, for example Delaware.</p></div>)}{!supportsVerification(profile) && <p role="status">Draft only. Verification and submission for this country are not available yet.</p>}</>}</>}
 {step === 'documents' && <>{!supportsVerification(profile)&&<p role="status">{countryConfig(profile.country).collection?'Draft evidence collection only. Local policy and verification provider access are awaiting approval.':'Document requirements are not configured for this country. Save your draft to continue later.'}</p>}{documents()}</>}
 {step === 'bank' && <>{field('bank.holder', 'Account holder', 'text', true)}{field('bank.account', 'Account number', 'text', true)}{field('bank.name', 'Bank name')}{countryConfig(profile.country).routing.map(r=><span key={r.key}>{field('bank.'+r.key,r.label,'text',true)}</span>)}{profile.country==='GB' && <>{field('bank.iban','IBAN')}{field('bank.bic','SWIFT/BIC')}</>}{profile.country==='IN' && ifscBank(profile.bank.ifsc) && <p className="subtle" role="status">Bank: <strong>{ifscBank(profile.bank.ifsc)}</strong> (TEST lookup from the IFSC; branch not checked).{!profile.bank.name && <> <button type="button" className="onboarding-correction" onClick={() => change('bank.name', ifscBank(profile.bank.ifsc))}>Use this bank name</button></>}</p>}{profile.country==='US' && selectField('bank.accountType','Account type',[['CHECKING','Checking'],['SAVINGS','Savings']],true)}{!countryConfig(profile.country).collection && <p role="status">Bank routing requirements are not configured for this country. Draft only.</p>}<p className="subtle">Use the business settlement account. Ownership verification and settlement approval are separate.</p></>}
 {step === 'business' && <div className="onboarding-business-details"><p className="onboarding-field-help">The public operating name of your company, if it’s different from your legal business name.</p>{field('publicName', 'Business name')}<h2>Business address</h2><p className="onboarding-field-help">The physical location where you operate your business. This may or may not be the same as your registered business address.</p><label className="field">Country<select className="select" value={profile.country} disabled aria-label="Business address country">{countryCatalogue.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}</select></label>{addr('address')}{profile.country === 'US' && <p className="onboarding-field-help">If your business is registered in the US but you operate in another country, provide your US registered business address.</p>}{field('phone', 'Business phone number', 'tel', true)}<p className="onboarding-field-help">Your phone number is required to be in the country of your account.</p>{field('website', 'Business website', 'url', profile.capabilities.includes('WEB_CHECKOUT'))}<p className="onboarding-field-help">We use this to verify your business and what you sell. If you don’t have a website, provide a URL for your social media profile or mobile app.</p><div className="onboarding-field-help">Your website must:<ul><li>Be viewable and not password-protected</li><li>Match the business name you provided to ZoikoPay</li></ul></div><label><input type="checkbox" checked={Boolean(profile.operatingAddress)} onChange={e => change('operatingAddress', e.target.checked ? { ...profile.address } : null)}/> Operating address is different</label>{profile.operatingAddress && addr('operatingAddress')}</div>}
 {['representative', 'owners'].includes(step) && <>{step === 'representative' && <p className="onboarding-field-help">This form must be filled out by someone with significant control and management of your business. If that’s not you, make sure to ask the right person to continue.</p>}{profile.entity === 'TRUST' && field('beneficiaryClass', 'Beneficiary or class of beneficiaries', 'text', !people.some(p => p.roles.includes('BENEFICIARY')))}{people.map((person, i) => step === 'representative' && !person.roles.includes('REPRESENTATIVE') ? null : <section className="onboarding-person" key={person.id}>{step !== 'representative' && <h3>{person.name || 'Person ' + (i + 1)}</h3>}{representativeName(i)}{field(`people.${i}.email`, 'Email address', 'email', person.roles.includes('REPRESENTATIVE'))}{step !== 'owners' && <>{field(`people.${i}.title`, 'Job title')}{field(`people.${i}.dob`, 'Date of birth', 'date', person.roles.includes('REPRESENTATIVE'))}</>}{step === 'owners' ? <><label className="field">Identity document type<select className="select" value={person.identityType} onChange={e=>change(`people.${i}.identityType`,e.target.value)}>{countryConfig(person.residenceCountry??profile.country).identityTypes.map(t=><option key={t} value={t}>{labels[t]}</option>)}</select></label>{field(`people.${i}.identityReference`,'Government-issued ID number','password',true)}<button type="button" className="onboarding-correction" onClick={()=>void go('documents')}>Upload an ID document instead</button></> : step === 'representative' ? <RepresentativeVerification person={person} businessCountry={profile.country} onChange={next => change(`people.${i}`, next)}/> : <><h3>Home address</h3>{addr(`people.${i}.address`)}{field(`people.${i}.phone`, 'Phone number', 'tel', person.roles.includes('REPRESENTATIVE'))}</>}{step === 'owners' && <details className="onboarding-owner-details"><summary>Required owner details</summary><label className="field">Country of residence<select className="select" value={person.residenceCountry??profile.country} onChange={e=>change(`people.${i}.residenceCountry`,e.target.value)}>{countryCatalogue.map(c=><option key={c.code} value={c.code}>{c.label}</option>)}</select></label>{field(`people.${i}.title`, 'Job title')}{field(`people.${i}.dob`, 'Date of birth', 'date', person.roles.includes('REPRESENTATIVE'))}<h3>Home address</h3>{addr(`people.${i}.address`)}{field(`people.${i}.phone`, 'Phone number', 'tel', person.roles.includes('REPRESENTATIVE'))}<button type="button" className="btn" onClick={()=>{if(window.confirm('Is this person’s current home address the same as the business address?'))change(`people.${i}.address`,structuredClone(profile.address));}}>Use business address if also home address</button>{profile.country==='IN' && field(`people.${i}.pan`, 'Personal PAN', 'text', true)}{['INDIVIDUAL','SOLE_PROPRIETOR'].includes(profile.entity)&&profile.pan&&person.pan!==profile.pan&&<button type="button" className="btn" onClick={()=>change(`people.${i}.pan`,profile.pan)}>Use proprietor’s PAN</button>}<label className="field">Ownership %<input className="input" type="number" min="0" max="100" value={person.ownership} onChange={e => change(`people.${i}.ownership`, Number(e.target.value))}/></label><div className="row">{(['REPRESENTATIVE', 'OWNER', 'DIRECTOR', 'PARTNER', 'TRUSTEE', 'SETTLOR', 'BENEFICIARY', 'CONTROLLER'] as const).filter(role => ['REPRESENTATIVE', 'OWNER', 'CONTROLLER'].includes(role) || role === 'DIRECTOR' && profile.entity === 'COMPANY' || role === 'PARTNER' && ['PARTNERSHIP', 'LLP'].includes(profile.entity) || ['TRUSTEE', 'SETTLOR', 'BENEFICIARY'].includes(role) && profile.entity === 'TRUST' || person.roles.includes(role)).map(role => <label key={role}><input type="checkbox" checked={person.roles.includes(role)} onChange={e => change(`people.${i}.roles`, e.target.checked ? [...person.roles, role] : person.roles.filter(x => x !== role))}/>{role.toLowerCase().replaceAll('_', ' ')}</label>)}</div><button type="button" className="btn" onClick={() => change('people', people.filter(p => p.id !== person.id))}>Remove person</button></details>}</section>)}{step === 'owners' && <button type="button" className="btn" onClick={() => change('people', [...people, { ...newPerson(), roles: ['OWNER'] }])}>Add owner or signatory</button>}{step === 'owners' && profile.country === 'GB' && ['COMPANY','LLP'].includes(profile.entity) && <div className="onboarding-field-help"><p>Add every director and every person with significant control (PSC): anyone with over 25% of the shares or votes, or who can appoint or remove most of the directors.</p><label><input type="checkbox" checked={profile.pscConfirmed === true} onChange={e => change('pscConfirmed', e.target.checked)}/> The people listed match our PSC register at Companies House</label>{fields.filter(x => x.path === 'pscConfirmed').map(x => <small className="onboarding-error" key={x.message}>{x.message}</small>)}</div>}</>}
 {step === 'products' && <><label className="field" id="product-category-label"><span>Category <span className="onboarding-required">*</span></span></label><p className="onboarding-field-help" id="product-category-help">Select the option that best matches what you’ll offer.</p><details className="onboarding-category-picker"><summary aria-labelledby="product-category-label" aria-describedby="product-category-help">{({SOFTWARE:'Software',CLOTHING:'Clothing and accessories',CONSULTING:'Consulting services',RETAIL:'Retail',DIGITAL:'Digital products',FOOD:'Food and drink',PROFESSIONAL:'Professional services',REGULATED:'Regulated activities'} as Record<string,string>)[profile.category] || 'Choose an option'}</summary><label className="field"><span className="sr-only">Search business categories</span><input className="input" aria-label="Search business categories" type="search" placeholder="Search…" value={categorySearch} onChange={e=>setCategorySearch(e.target.value)}/></label><div className="onboarding-category-options"><button type="button" onClick={e=>{change('category','');setCategorySearch('');const panel=e.currentTarget.closest<HTMLDetailsElement>('.onboarding-category-picker');if(panel){panel.open=false;panel.querySelector('summary')?.focus();}}}>Choose an option</button>{[
 {heading:'Most popular',options:[['SOFTWARE','Software'],['CLOTHING','Clothing and accessories'],['CONSULTING','Consulting services']]},
 {heading:'Retail',options:[['RETAIL','Retail']]},
 {heading:'Digital products',options:[['DIGITAL','Digital products']]},
 {heading:'Food and drink',options:[['FOOD','Food and drink']]},
 {heading:'Professional services',options:[['PROFESSIONAL','Professional services']]},
 {heading:'Regulated activities',options:[['REGULATED','Regulated activities']]}
].map(group=>{const matches=group.options.filter(([,label])=>label?.toLowerCase().includes(categorySearch.toLowerCase())||group.heading.toLowerCase().includes(categorySearch.toLowerCase()));return matches.length>0&&<details className="onboarding-category-group" key={group.heading} open={categorySearch?true:group.heading==='Most popular'?true:undefined}><summary>{group.heading}</summary>{matches.map(([key,label])=><button type="button" key={key} aria-pressed={profile.category===key} onClick={e=>{change('category',key);setCategorySearch('');const panel=e.currentTarget.closest<HTMLDetailsElement>('.onboarding-category-picker');if(panel){panel.open=false;panel.querySelector('summary')?.focus();}}}>{label}{profile.category===key?' ✓':''}</button>)}</details>;})}{!['Software','Clothing and accessories','Consulting services','Retail','Digital products','Food and drink','Professional services','Regulated activities'].some(label=>label.toLowerCase().includes(categorySearch.toLowerCase()))&&<p role="status">No matching categories.</p>}</div></details><label className="field"><span>Description <span className="onboarding-required">*</span></span><small className="onboarding-field-help">Describe the types of products or services you offer.</small><textarea className="input" rows={5} maxLength={2000} value={profile.description} onChange={e=>change('description',e.target.value)}/></label><details className="onboarding-product-additional"><summary>Payment options and business declarations</summary><p className="subtle">Complete the required declarations before continuing.</p>{(['CARD_PAYMENTS', 'WEB_CHECKOUT', 'CROSS_BORDER'] as const).map(c => <label className="field" key={c}><span><input type="checkbox" checked={profile.capabilities.includes(c)} onChange={e => change('capabilities', e.target.checked ? [...profile.capabilities, c] : profile.capabilities.filter(x => x !== c))}/>{c === 'CARD_PAYMENTS' ? 'Credit and debit cards' : c === 'WEB_CHECKOUT' ? 'Website checkout' : 'Cross-border payments · authorisation required'}</span></label>)}{['pep', 'complexOwnership'].map(path => <label className="field" key={path}>{path === 'pep' ? 'Politically exposed person declaration' : 'Indirect or complex ownership declaration'} *<select className="select" value={val(path) === null ? '' : String(val(path))} onChange={e => change(path, e.target.value === '' ? null : e.target.value === 'true')}><option value="">Choose an answer</option><option value="false">No</option><option value="true">Yes</option></select></label>)}{(profile.pep || profile.complexOwnership || profile.capabilities.includes('CROSS_BORDER')) && field('sourceOfFunds', 'Source of funds', 'text', true)}</details></>}
 {step === 'public' && <>
 <section className="public-phone"><label className="field" htmlFor="support-phone">Customer support phone number</label><p className="onboarding-field-help">Prefilled from your company information. Customers can use this number to contact you, or you can enter a different one.</p><div className="public-phone-controls"><select className="select" aria-label="Support phone country code" value={supportPhoneCountry||profile.country} onChange={e=>setSupportPhoneCountry(e.target.value)}>{countryCatalogue.map(c=><option key={c.code} value={c.code}>{String.fromCodePoint(...Array.from(c.code).map(ch=>127397+ch.charCodeAt(0)))} {callingCodes[c.code]?'+'+callingCodes[c.code]:c.code}</option>)}</select><input id="support-phone" className="input" type="tel" autoComplete="tel" value={profile.support.phone} placeholder={callingCodes[supportPhoneCountry||profile.country]?'+'+callingCodes[supportPhoneCountry||profile.country]+' …':''} onChange={e=>change('support.phone',e.target.value&&!e.target.value.startsWith('+')&&callingCodes[supportPhoneCountry||profile.country]?'+'+callingCodes[supportPhoneCountry||profile.country]+e.target.value.replace(/[ ()-]/g,''):e.target.value)}/></div></section>
 <label className="public-phone-toggle"><input type="checkbox" role="switch" checked={profile.support.showPhone} onChange={e=>change('support.showPhone',e.target.checked)}/> Show phone number on receipts and invoices</label><p className="onboarding-field-help">Displays your support number on receipts and invoices. Statement display depends on the payment provider.</p>
 <section className="public-address"><h2>Customer support address</h2><select className="select" aria-label="Customer support address country" value={profile.country} disabled>{countryCatalogue.map(c=><option key={c.code} value={c.code}>{c.label}</option>)}</select>{['line1','line2','city','region','postal'].map(key=>key==='region'&&subdivisions[profile.country]?<select className="select" aria-label="Customer support state" key={key} value={profile.support.address?.region??''} onChange={e=>change('support.address',{line1:'',line2:'',city:'',postal:'',...profile.support.address,region:e.target.value})}><option value="">State / Province</option>{profile.support.address?.region&&!subdivisions[profile.country]?.includes(profile.support.address.region)&&<option>{profile.support.address.region}</option>}{subdivisions[profile.country]?.map(r=><option key={r}>{r}</option>)}</select>:<input className="input" key={key} aria-label={'Customer support '+({line1:'address line 1',line2:'address line 2',city:'city',region:'state',postal:'postal code'}[key])} placeholder={({line1:'Address Field 1',line2:'Address Field 2',city:'City',region:'State / Province',postal:'Postal code'})[key]} value={profile.support.address?.[key as keyof NonNullable<Profile['support']['address']>]??''} onChange={e=>change('support.address',{line1:'',line2:'',city:'',region:'',postal:'',...profile.support.address,[key]:e.target.value})}/>)}</section>

 </> }
 {step === 'descriptor' && <>
 <label className="field"><span>Statement descriptor</span><small className="onboarding-field-help">Zoiko Pay’s suggestions are auto-generated, so check for mistakes.</small><input className="input" aria-label="Statement descriptor" aria-required="true" list="descriptor-suggestions" maxLength={22} value={profile.descriptor} onChange={e=>change('descriptor',e.target.value)}/><datalist id="descriptor-suggestions">{[...new Set([profile.publicName,profile.legalName].map(name=>name.replace(/[^A-Za-z0-9 .-]/g,'').toUpperCase().slice(0,22)).filter(Boolean))].map(name=><option key={name} value={name}/>)}</datalist></label>
 <div className="descriptor-preview" aria-label="Bank statement preview" aria-live="polite"><span aria-hidden="true">▥</span><div><span className="descriptor-preview-line"/><span>$XX.XX</span></div><div><strong>{profile.descriptor||'YOUR BUSINESS'}</strong><span>$XXX.XX</span></div><div><span className="descriptor-preview-line"/><span>$XX.XX</span></div></div><p className="onboarding-field-help">Your statement descriptor shows up on your customers’ bank or credit card statements.</p>
 <label className="field descriptor-short"><span>Shortened descriptor <small className="descriptor-optional">Optional</small></span><input className="input" aria-label="Shortened descriptor" list="short-descriptor-suggestions" maxLength={10} placeholder="Choose an option" value={profile.shortDescriptor} onChange={e=>change('shortDescriptor',e.target.value)}/><datalist id="short-descriptor-suggestions">{[...new Set([profile.descriptor,profile.publicName,profile.legalName].map(name=>name.replace(/[^A-Za-z0-9 .-]/g,'').toUpperCase().slice(0,10)).filter(Boolean))].map(name=><option key={name} value={name}/>)}</datalist></label><p className="onboarding-field-help">When you add custom text to a card payment, this short name appears first on the statement. For example, RIVERA and MUG appear as RIVERA* MUG. If you leave this blank, your regular statement descriptor appears first instead, shortened if needed. For Latin text, use 2–10 characters.</p>
 </> }
 {step === 'security' && <><p className="security-description">Zoiko Pay requires two-step authentication in order to keep your account secure. By using these authentication methods in addition to your password, you make it much harder for someone else to sign in to your account.</p><p className="security-description">These settings apply only to you. Anyone you invite to your team will need to configure their own two-step authentication.</p><p className="security-description">We strongly encourage enabling multiple forms of two-step authentication as a backup in case you lose access.</p><p className="security-label">Choose a method</p>{enrolling && <div className="security-setup-prompt" role="status"><strong>Follow the browser prompts to continue.</strong><button type="button" className="btn" onClick={()=>securityWindow.current?.focus()}>Return to setup</button><button type="button" className="btn" onClick={()=>securityWindow.current?.close()}>Cancel</button></div>}<div className="security-methods">{([['passkey','Add passkey'],['security_key','Add security key'],['authenticator','Add authenticator app']] as const).map(([method,label])=><button type="button" className="btn" key={method} disabled={busy || enrolling} onClick={()=>void enrollSecurity(method)}>{label}</button>)}</div><details className="security-additional"><summary>Show additional options</summary><button type="button" className="btn" disabled={busy} onClick={()=>void setupBackupCode()}>Save backup code</button><button type="button" className="btn" disabled={busy} onClick={()=>setRecovering(true)}>Use backup code</button> {security&&<a href={security.accountUrl} target="_blank" rel="noopener noreferrer">Manage account security</a>}<p>Your device manages passkeys and PINs. Local sandbox backup codes replace local passkeys only.</p></details>{(backupCode||recovering)&&<BackupCodeDialog code={backupCode} onClose={()=>{if(backupCode)setPasskeyDialog('complete');setBackupCode(undefined);setRecovering(false);}} onRecovered={()=>{setRecovering(false);setSecurity(undefined);setMessage('Lost local passkeys replaced. Add a new passkey.');void refreshSecurity();}}/>}<button type="button" className="security-refresh" disabled={busy} onClick={()=>void refreshSecurity()}>Check account security</button><p role="status" className="security-enrollment-status">{security?.confirmed?'Account security confirmed. You can continue.':'Set up a two-step authentication method to continue.'}</p>{security?.methods.length? <ul className="security-enrolled">{security.methods.map(m=><li key={m}>{({'webauthn-passwordless':'Passkey','webauthn':'Security key','otp':'Authenticator app','recovery-authn-codes':'Recovery codes'} as Record<string,string>)[m]??'Security method'} · Enrolled</li>)}</ul>:null}</> }
 {['fraud','taxExtra','climate'].includes(step) && <OnboardingExtras step={step} profile={profile} onChange={value=>change('extraPreferences',value)} onNext={preferences=>{if(!preferences){void continueStep();return;}const next={...profile,extraPreferences:preferences};const target=steps[index+1]?.[0]??'review';setProfile(next);void save(target,next).then(ok=>{if(ok){setStep(target);heading.current?.focus();}});}}/>}
 {step === 'review' && <>{field('support.email','Customer support email','email',true)}{!supportsVerification(profile) && <p role="status">Your draft is saved. Submission is unavailable for this country or business structure. Authorised verification access and an approved local policy are required.</p>}<p>You won’t be able to submit until you complete all sections.</p>{!evidenceReady && <p className="onboarding-error">Required documents need attention. <button className="onboarding-correction" type="button" onClick={() => void go('documents')}>Review documents</button></p>}{!security?.confirmed && <p>Confirm account protection before submission. <button className="onboarding-correction" type="button" onClick={() => void go('security')}>Check account security</button></p>}{record.issues.length > 0 && <details className="onboarding-review-issues" open><summary>{record.issues.length} details need attention</summary><ul>{record.issues.map(x => <li key={x.path}><button type="button" className="onboarding-correction" onClick={() => void go(x.path.startsWith('people') || x.path === 'pscConfirmed' ? 'owners' : x.path.startsWith('bank') ? 'bank' : x.path === 'support.email' ? 'review' : x.path.startsWith('support') ? 'public' : ['pan', 'gstin', 'legalName', 'registration', 'stateOfFormation', 'vatNumber', 'udyam'].includes(x.path) || x.path.startsWith('taxIdentifiers') ? 'tax' : x.path === 'country' ? 'businessType' : x.path === 'descriptor' ? 'descriptor' : x.path.startsWith('address') || x.path === 'phone' ? 'business' : 'products')}>{x.message}</button></li>)}</ul></details>}{[['Business type and structure', labels[profile.entity], 'businessStructure'], ['Business', profile.legalName, 'business'], ['Tax', (profile.country==='IN'?profile.pan:profile.taxIdentifiers?.[profile.country]??'').replace(/.(?=.{4})/g, '•'), 'tax'], ['Owners', people.map(p => p.name).join(', '), 'owners'], ['Products', profile.description, 'products'], ['Bank and settlement', profile.bank.account ? 'Account ending ' + profile.bank.account.slice(-4) : '', 'bank'], ['Public details', profile.support.email, 'public'], ['Statement descriptor', profile.descriptor, 'descriptor'], ['Account security', security?.confirmed ? 'Confirmed by identity provider' : 'Refresh confirmation before submission', 'security'], ['Documents', String(record.requirements.filter(r => record.documents.some(d => d.active && d.slot === r.key && d.scan === 'CLEAN')).length) + ' of ' + record.requirements.length + ' ready', 'documents']].map(([name, value, target]) => <div className="onboarding-summary" key={name}><span><strong>{name}</strong><br />{value || 'Not provided'}</span><button type="button" className="btn" onClick={() => void go(target ?? 'review')}>Edit {name}</button></div>)}<p>Sandbox terms {options?.terms}: provide only fictional data; no payment acceptance, payouts or live financial services are activated. Your submission is retained for sandbox review under {options?.countries?.find(c => c.code === profile.country)?.policy ?? options?.policy}.</p>{(['authority', 'accuracy', 'test', 'external'] as const).map(key => <label className="field onboarding-consent" key={key}><span><input type="checkbox" checked={consent[key]} onChange={e => setConsent({ ...consent, [key]: e.target.checked })}/>{({ authority: 'I am authorised to submit this application.', accuracy: 'I confirm the information is accurate for this fictional test case.', test: 'I accept the sandbox terms and confirm all details and documents are fictional.', external: 'I consent to authorised provider sandbox checks for this submitted version for 24 hours.' })[key]}</span></label>)}<button type="button" className="btn btn-primary" disabled={busy || !supportsVerification(profile) || record.issues.length > 0 || !evidenceReady || !security?.confirmed || !consent.authority || !consent.accuracy || !consent.test} onClick={async () => { if (!await save())
            return; await command('submit', { version: current.current?.version, terms: options?.terms, authority: consent.authority, accuracy: consent.accuracy, testDataOnly: consent.test, externalConsent: consent.external }); }}>Agree and submit</button></>}
 </fieldset><footer className="onboarding-footer"><button className="btn" disabled={busy || index <= 0} onClick={() => void go(steps[index - 1]?.[0] ?? 'businessType')}>Back</button><button className="btn" disabled={busy} onClick={() => void save()}>Save draft</button>{index < steps.length - 1 && !['fraud','taxExtra','climate'].includes(step) && <button className="btn btn-primary" disabled={busy || step === 'security' && !security?.confirmed} onClick={() => void continueStep()}>Continue</button>}</footer></main></div>}</div>;
}

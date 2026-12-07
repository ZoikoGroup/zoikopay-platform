import {describe,it,expect} from 'vitest';
import {redactNote,safeHistory} from './kyc-history.js';
describe('KYC history redaction',()=>{
 it('masks identifiers without removing decision explanations',()=>{expect(redactNote('Mismatch ABCDE1234F bank 123456789012 email test@example.test')).toBe('Mismatch [PAN REDACTED] bank [NUMBER REDACTED] email [EMAIL REDACTED]');});
 it('preserves timestamps, immutable originals and safe correlation references',()=>{const value={at:new Date('2026-12-02T00:00:00.123Z'),detail:{reason:'Check ABCDE1234F',correlation_id:'trace_safe'}};expect(safeHistory(value)).toEqual({at:'2026-12-02T00:00:00.123Z',detail:{reason:'Check [PAN REDACTED]',correlation_id:'trace_safe'}});expect(value.detail.reason).toContain('ABCDE1234F');});
});

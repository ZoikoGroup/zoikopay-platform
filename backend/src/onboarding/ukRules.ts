/**
 * Free, offline UK format checks (TEST onboarding). They catch typing mistakes early; none of them is verification.
 * Sources: Royal Mail postcode format (BS 7666), Ofcom UK numbering (+44, no leading 0 after the country code),
 * DVLA driving licence number layout (surname, date of birth and initials are encoded in the 16 characters),
 * HM Passport Office (9-digit passport numbers).
 */
import { ageOn } from './usRules.js';

export const validUkPostcode = (postcode: string) => /^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$/i.test(postcode.trim());

/** A UK number in international form: +44 then 9 or 10 digits, never a 0 straight after the country code. */
export const validUkPhone = (phone: string) => /^\+44[1-9]\d{8,9}$/.test(phone.trim());

export const validUkPassport = (value: string) => /^\d{9}$/.test(value.trim());

/** DVLA licence number layout: 5 surname characters, 6 date digits, 2 initials, 1 digit, 2 check characters. */
export const UK_LICENCE_FORMAT = /^[A-Z9]{5}\d{6}[A-Z9]{2}\d[A-Z0-9]{2}$/;

/** The first five characters DVLA derives from a surname: letters only, "Mac" written "MC", padded with 9. */
export function licenceSurname(surname: string): string {
    let s = surname.toUpperCase().replace(/[^A-Z]/g, '');
    if (s.startsWith('MAC')) s = 'MC' + s.slice(3);
    return (s + '99999').slice(0, 5);
}

/** The six date digits DVLA derives from a YYYY-MM-DD date of birth (month + 50 is used for women, so both are accepted). */
export function licenceDates(dob: string): string[] {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
    if (!m) return [];
    const [, year, month, day] = m as unknown as [string, string, string, string];
    return [month, String(Number(month) + 50)].map(mm => year[2] + mm.padStart(2, '0') + day + year[3]);
}

export interface UkIssue { path: string; message: string }

/** Compares a UK driving licence number with the person's name and date of birth. Empty values are left to other rules. */
export function ukLicenceIssues(licence: string, name: string, dob: string, path: string): UkIssue[] {
    const value = licence.replace(/\s+/g, '').toUpperCase();
    if (!value) return [];
    if (!UK_LICENCE_FORMAT.test(value)) return [{ path, message: 'Enter the 16-character UK driving licence number, for example MORGA753116SM9IJ.' }];
    const words = name.trim().split(/\s+/).filter(Boolean);
    const surname = words.at(-1) ?? '';
    if (surname && value.slice(0, 5) !== licenceSurname(surname)) return [{ path, message: 'The licence number does not match the surname. Check the surname and the licence number.' }];
    const dates = licenceDates(dob);
    if (dates.length && !dates.includes(value.slice(5, 11))) return [{ path, message: 'The licence number does not match the date of birth. Check both.' }];
    const first = words.length > 1 ? (words[0] ?? '')[0]?.toUpperCase() : undefined;
    if (first && value[11] !== first) return [{ path, message: 'The licence number does not match the first name initial. Check the name and the licence number.' }];
    return [];
}

/** Adult check shared with the US rules. */
export const isAdult = (dob: string, today: string) => !(/^\d{4}-\d{2}-\d{2}$/.test(dob) && dob < today && ageOn(dob, today) < 18);

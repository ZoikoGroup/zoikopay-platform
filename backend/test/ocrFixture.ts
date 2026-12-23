/** Explicit fabricated OCR matches for isolated approval tests only. Never imported by application source. */
import type { Application } from '../src/onboarding/service.js';
import { OCR_VERSION, ocrBinding, ocrFields } from '../src/onboarding/ocr.js';
export function syntheticOcrMatches(a: Application) {
 for (const d of a.documents) d.ocr = {version:OCR_VERSION,binding:ocrBinding(a.profile,d),status:'MATCH',reason:'synthetic_test_fixture_only',authenticity:'NOT_ASSESSED',fields:ocrFields(a.profile,d).map(f=>({field:f.key,status:'MATCH',reason:'synthetic_test_fixture_only',confidence:1}))};
}

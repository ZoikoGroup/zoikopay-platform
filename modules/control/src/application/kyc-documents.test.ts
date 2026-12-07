import {it,expect} from 'vitest';
import {documentFieldFindings,type Extraction} from './kyc-documents.js';
const extraction=(fields:Record<string,string>,simulated=false):Extraction=>({text:'Fictional OCR text',fields,simulated,engine:'TEST',authenticity:'NOT_ESTABLISHED'});
it('requires manual confirmation for absent real OCR fields without inventing mismatches',()=>{expect(documentFieldFindings({name:'Fictional Owner',address:'Test Street'},extraction({}))).toEqual(['manual_field_confirmation_required']);});
it('retains genuine extracted mismatches and tolerates only case and outer whitespace',()=>{expect(documentFieldFindings({name:'Fictional Owner'},extraction({name:'Another Owner'}))).toEqual(['mismatch:name']);expect(documentFieldFindings({name:'Fictional Owner'},extraction({name:' fictional owner '}))).toEqual([]);});
it('keeps synthetic fixtures strict when required fields are missing',()=>{expect(documentFieldFindings({name:'Fictional Owner'},extraction({},true))).toEqual(['mismatch:name']);});

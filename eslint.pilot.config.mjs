import js from '@eslint/js';
import ts from 'typescript-eslint';
export default ts.config({ignores:['**/dist/**','**/node_modules/**']},js.configs.recommended,...ts.configs.recommended,{files:['**/*.ts','**/*.mjs'],languageOptions:{globals:{process:'readonly',console:'readonly',URL:'readonly',URLSearchParams:'readonly',Buffer:'readonly',setTimeout:'readonly',fetch:'readonly',setInterval:'readonly',clearInterval:'readonly'}},rules:{'@typescript-eslint/no-non-null-assertion':'off'}});

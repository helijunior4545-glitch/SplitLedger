import tseslint from 'typescript-eslint';
export default [
 ...tseslint.configs.recommended.map(config=>({...config,files:['src/**/*.ts']})),
 {files:['src/**/*.ts'],rules:{'@typescript-eslint/consistent-type-imports':'error'}}
];

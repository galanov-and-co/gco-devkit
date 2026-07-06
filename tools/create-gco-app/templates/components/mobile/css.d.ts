// Ambient declarations so `import './x.css'` / `.module.css` typecheck under
// `verbatimModuleSyntax`. React Native has no CSS, but the web target (and any
// future NativeWind opt-in) resolves these. Required for `tsc --noEmit` — see
// design §5.1.
declare module '*.css';

declare module '*.module.css' {
  const classes: { readonly [key: string]: string };
  export default classes;
}

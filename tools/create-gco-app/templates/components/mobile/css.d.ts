// Ambient declarations so `import './x.css'` / `.module.css` typecheck under
// `verbatimModuleSyntax`. The Uniwind token config (`src/global.css`) is wired
// through Metro (`cssEntryFile`) rather than imported, but the web target and
// any `.module.css` import still resolve through these. Required for
// `tsc --noEmit` — see design §5.1.
declare module '*.css';

declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}

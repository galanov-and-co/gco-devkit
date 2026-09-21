// Ambient declarations so `import './x.css'` / `.module.css` typecheck under
// `verbatimModuleSyntax`. The root layout imports the Uniwind token config
// (`src/global.css`) to put it in the bundler's module graph
// (mobile/styling.md §1), and the web target and any `.module.css` import
// resolve through these too. Required for `tsc --noEmit` — see design §5.1.
declare module '*.css';

declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}

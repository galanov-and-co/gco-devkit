# zsh completion for create-gco-app.
# Install: create-gco-app completion zsh >> ~/.zshrc
_create_gco_app() {
  local -a candidates
  candidates=( ${(@f)"$(create-gco-app __complete "${words[@]:1}" 2>/dev/null)"} )
  candidates=( ${candidates:#} )
  (( ${#candidates} )) && compadd -a candidates
}
compdef _create_gco_app create-gco-app

# bash completion for create-gco-app.
# Install: create-gco-app completion bash >> ~/.bashrc
#
# Limitation: --flag=value style is split by bash's COMP_WORDBREAKS.
# Use --flag value (space-separated) for value completion.
_create_gco_app() {
  local out
  out=$(create-gco-app __complete "${COMP_WORDS[@]:1}" 2>/dev/null)
  local IFS=$'\n'
  COMPREPLY=( $out )
}
complete -F _create_gco_app create-gco-app

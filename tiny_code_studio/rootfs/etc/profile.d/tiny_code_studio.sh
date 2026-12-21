# Tiny Code Studio terminal: a readable prompt, a couple of aliases, tab completion for `ha`.
if [ -n "$BASH_VERSION" ]; then
    PS1='\[\e[1;32m\]tiny-code\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ '
    if command -v ha >/dev/null 2>&1; then
        # shellcheck disable=SC1090
        . <(ha completion bash 2>/dev/null)
    fi
fi
alias ll='ls -lah'
alias la='ls -A'
export EDITOR=nano

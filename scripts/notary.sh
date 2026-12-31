# Source it, call `notary_init PROFILE TEAM_ID` once, then `notary ARGS...` in place of `xcrun
# notarytool ARGS... --keychain-profile PROFILE`.
# A locked Mac hides the saved keychain profile (and store-credentials "validated" saves nothing),
# so it falls back to the secrets APPLE_NOTARY_ID and APPLE_NOTARY_PASSWORD via the `secret` CLI.
# Neither value enters this script's environment: `secret run` hands them to one notarytool
# process at a time.

notary_init() { # notary_init PROFILE TEAM_ID: 0 when one way signs in; sets NOTARY_VIA
    NOTARY_PROFILE_=$1
    NOTARY_TEAM_=$2
    if [ -n "$1" ] && xcrun notarytool history --keychain-profile "$1" >/dev/null 2>&1; then
        NOTARY_VIA="the keychain profile '$1'"
        return 0
    fi
    if command -v secret >/dev/null 2>&1 \
        && secret has APPLE_NOTARY_ID >/dev/null 2>&1 \
        && secret has APPLE_NOTARY_PASSWORD >/dev/null 2>&1; then
        NOTARY_VIA="the secrets APPLE_NOTARY_ID + APPLE_NOTARY_PASSWORD"
        notary history >/dev/null 2>&1 && return 0
    fi
    NOTARY_VIA=""
    return 1
}

notary() { # notary ARGS...: xcrun notarytool ARGS..., signed in the way notary_init chose
    case "$NOTARY_VIA" in
        "the keychain profile"*) xcrun notarytool "$@" --keychain-profile "$NOTARY_PROFILE_" ;;
        "the secrets"*)
            secret run -k APPLE_NOTARY_ID -k APPLE_NOTARY_PASSWORD -- sh -c \
                'team=$1; shift; exec xcrun notarytool "$@" --apple-id "$APPLE_NOTARY_ID" --team-id "$team" --password "$APPLE_NOTARY_PASSWORD"' \
                sh "$NOTARY_TEAM_" "$@"
            ;;
        *) echo "notary: call notary_init first" >&2; return 1 ;;
    esac
}

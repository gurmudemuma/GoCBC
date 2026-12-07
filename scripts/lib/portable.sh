#!/usr/bin/env bash

if [ "${GO_CBC_PORTABLE_LOADED:-}" = "1" ]; then
    return 0
fi
GO_CBC_PORTABLE_LOADED=1

portable_sed_in_place() {
    local expression="$1"
    local file="$2"
    local temp_file
    local status

    temp_file="$(mktemp "${TMPDIR:-/tmp}/gocbc-sed.XXXXXX")" || return 1
    if sed "$expression" "$file" > "$temp_file"; then
        if cat "$temp_file" > "$file"; then
            rm -f "$temp_file"
            return 0
        else
            status=$?
        fi
    else
        status=$?
    fi
    rm -f "$temp_file"
    return "$status"
}

portable_json_field() {
    local file="$1"
    local field="$2"
    node -e '
        const fs = require("fs");
        const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))[process.argv[2]];
        if (value !== undefined && value !== null) process.stdout.write(String(value));
    ' "$file" "$field"
}

portable_json_field_from_text() {
    local json="$1"
    local field="$2"
    printf '%s' "$json" | node -e '
        let input = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => { input += chunk; });
        process.stdin.on("end", () => {
            const value = JSON.parse(input)[process.argv[1]];
            if (value !== undefined && value !== null) process.stdout.write(String(value));
        });
    ' "$field"
}

portable_chaincode_field() {
    local text="$1"
    local field="$2"
    local value

    case "$field" in
        Version)
            value="$(printf '%s\n' "$text" | sed -nE 's/.*Version:[[:space:]]*([0-9.]+).*/\1/p' | head -n 1)"
            ;;
        Sequence)
            value="$(printf '%s\n' "$text" | sed -nE 's/.*Sequence:[[:space:]]*([0-9]+).*/\1/p' | head -n 1)"
            ;;
        *)
            return 2
            ;;
    esac
    [ -n "$value" ] || return 1
    printf '%s\n' "$value"
}

portable_package_id() {
    local value
    value="$(printf '%s\n' "$1" | sed -nE 's/.*(coffee_[^[:space:]]+).*/\1/p' | head -n 1)"
    [ -n "$value" ] || return 1
    printf '%s\n' "$value"
}

portable_labeled_package_id() {
    local text="$1"
    local label="$2"
    local value
    value="$(printf '%s\n' "$text" | sed -nE "s/.*(${label}:[[:xdigit:]]{64}).*/\\1/p" | head -n 1)"
    [ -n "$value" ] || return 1
    printf '%s\n' "$value"
}

portable_package_version() {
    local value
    value="$(printf '%s\n' "$1" | sed -nE 's/.*coffee_([0-9.]+):.*/\1/p' | head -n 1)"
    [ -n "$value" ] || return 1
    printf '%s\n' "$value"
}

portable_md5_file() {
    local file="$1"
    local digest

    if command -v md5sum >/dev/null 2>&1; then
        md5sum -- "$file"
    elif command -v md5 >/dev/null 2>&1; then
        digest="$(md5 -q "$file")" || return 1
        printf '%s  %s\n' "$digest" "$file"
    else
        printf '%s\n' "Neither md5sum nor md5 is available." >&2
        return 127
    fi
}

portable_md5_stream() {
    if command -v md5sum >/dev/null 2>&1; then
        md5sum | awk '{print $1}'
    elif command -v md5 >/dev/null 2>&1; then
        md5 -q
    else
        printf '%s\n' "Neither md5sum nor md5 is available." >&2
        return 127
    fi
}

portable_sha256_file() {
    local file="$1"
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -- "$file"
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$file"
    else
        printf '%s\n' "Neither sha256sum nor shasum is available." >&2
        return 127
    fi
}

portable_run_timeout() {
    local seconds="$1"
    shift
    node -e '
        const { spawnSync } = require("child_process");
        const seconds = Number(process.argv[1]);
        const command = process.argv[2];
        const args = process.argv.slice(3);
        const result = spawnSync(command, args, {
            encoding: "utf8",
            env: process.env,
            timeout: seconds * 1000,
            windowsHide: true
        });
        if (result.stdout) process.stdout.write(result.stdout);
        if (result.stderr) process.stderr.write(result.stderr);
        if (result.error) {
            if (result.error.code === "ETIMEDOUT") process.exit(124);
            console.error(`Could not run ${command}: ${result.error.message}`);
            process.exit(1);
        }
        process.exit(result.status === null ? 1 : result.status);
    ' "$seconds" "$@"
}

portable_date_after_days() {
    local days="$1"
    node -e '
        const days = Number(process.argv[1]);
        if (!Number.isInteger(days)) {
            console.error("days must be an integer");
            process.exit(2);
        }
        const value = new Date();
        value.setDate(value.getDate() + days);
        process.stdout.write(new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
    ' "$days"
}

portable_date_from_offset() {
    local offset="$1"
    local format="${2:--I}"
    node -e '
        const match = process.argv[1].match(/^([+-]?\d+)\s+(days?|months?|years?)$/i);
        if (!match) {
            console.error(`Unsupported date offset: ${process.argv[1]}`);
            process.exit(2);
        }
        const amount = Number(match[1]);
        const unit = match[2].toLowerCase();
        const value = new Date();
        if (unit.startsWith("day")) {
            value.setDate(value.getDate() + amount);
        } else if (unit.startsWith("year")) {
            value.setFullYear(value.getFullYear() + amount);
        } else {
            const day = value.getDate();
            value.setDate(1);
            value.setMonth(value.getMonth() + amount);
            const endOfMonth = new Date(value.getFullYear(), value.getMonth() + 1, 0).getDate();
            value.setDate(Math.min(day, endOfMonth));
        }
        const date = new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        if (process.argv[2] === "-I" || process.argv[2] === "+%Y-%m-%d" || process.argv[2] === "+%F") {
            process.stdout.write(date);
        } else {
            console.error(`Unsupported date format: ${process.argv[2]}`);
            process.exit(2);
        }
    ' "$offset" "$format"
}

date() {
    if [ "${1:-}" = "-d" ] || [ "${1:-}" = "--date" ]; then
        local offset="${2:-}"
        shift 2
        portable_date_from_offset "$offset" "${1:--I}"
    else
        command date "$@"
    fi
}

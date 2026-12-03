#!/usr/bin/env bash
# Host paths for docker cp / docker-compose -f on Linux and Git Bash (MSYS).
# Requires GO_CBC_ROOT (source scripts/lib/load-repo-root.sh or repo-root.sh).

gocbc_docker_host_path() {
  local p="${1:?path}"
  case "$(uname -s 2>/dev/null)" in
    MINGW* | MSYS* | CYGWIN*)
      if command -v cygpath >/dev/null 2>&1; then
        cygpath -w "$p"
      else
        # Git Bash without cygpath: Docker Desktop accepts C:/ style
        if [[ "$p" =~ ^/[a-zA-Z]/ ]]; then
          local drive="${p:1:1}"
          local rest="${p:2}"
          rest="${rest#/}"
          echo "${drive^^}:/${rest}"
        else
          echo "$p"
        fi
      fi
      ;;
    *)
      echo "$p"
      ;;
  esac
}
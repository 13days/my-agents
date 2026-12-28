#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
swiftc -parse-as-library Sources/MyAgents/{Panel,Models,Workspace,Markdown,ReplyTurn}.swift Tests/ClientChecks.swift -o .build/client-checks
node Tests/loopback.cjs

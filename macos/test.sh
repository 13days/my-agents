#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .build
swiftc -parse-as-library Sources/MyAgents/{Panel,ImageInput,Models,Shortcuts,LiveInput,RunDisplay,Workspace,ChatActions,ChatExport,Markdown,ReplyTurn,ReplyWork,Questions,Appearance,ScrollIntent}.swift Tests/ClientChecks.swift -o .build/client-checks
node Tests/loopback.cjs
if [[ "${1:-}" == "--window" ]]; then
    swiftc -parse-as-library -swift-version 5 -O -whole-module-optimization -D WINDOW_CHECKS \
        Sources/MyAgents/*.swift Tests/{WindowChecks,ShortcutChecks}.swift -o .build/window-checks
    node Tests/loopback.cjs --shortcuts
    node Tests/loopback.cjs --window
fi
if [[ "${1:-}" == "--engines" ]]; then
    swiftc -parse-as-library Sources/MyAgents/{Panel,ImageInput,Models,Shortcuts,LiveInput,RunDisplay,Workspace,ChatActions,ChatExport,Markdown,ReplyTurn,ReplyWork,Questions,Appearance,ScrollIntent}.swift Tests/LiveInputChecks.swift -o .build/live-input-checks
    node Tests/managed-input.cjs
fi

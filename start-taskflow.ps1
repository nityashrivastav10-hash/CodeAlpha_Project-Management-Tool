$systemNode = Get-Command node -ErrorAction SilentlyContinue
$bundledNode = "C:\Users\asus\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"

if ($systemNode) {
  & $systemNode.Source server.js
} elseif (Test-Path $bundledNode) {
  & $bundledNode server.js
} else {
  Write-Error "Node.js was not found. Install Node.js or run this inside the Codex runtime."
}

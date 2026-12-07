[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$ScriptPath,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ScriptArguments
)

$node = Get-Command node -ErrorAction Stop
$runner = Join-Path $PSScriptRoot 'run-script.js'
& $node.Source $runner $ScriptPath @ScriptArguments
exit $LASTEXITCODE

# scripts/migrate.ps1
#
# PowerShell wrapper for Prisma migration commands that temporarily switches
# DATABASE_URL to MIGRATION_DATABASE_URL (dedicated migration credential) while
# leaving the runtime DATABASE_URL untouched.
#
# Usage (from backend/):
#   powershell -ExecutionPolicy Bypass -File scripts\migrate.ps1 dev
#   powershell -ExecutionPolicy Bypass -File scripts\migrate.ps1 deploy
#   powershell -ExecutionPolicy Bypass -File scripts\migrate.ps1 status
#
# Equivalent npm scripts:
#   npm run prisma:migrate:dev
#   npm run prisma:migrate:deploy
#   npm run prisma:migrate:status
#
# Safety rules:
#   * Only dev | deploy | status are accepted (rejects reset, db push, etc.).
#   * MIGRATION_DATABASE_URL is read from .env via dotenv and never echoed.
#   * DATABASE_URL is restored to its original value after execution.
#   * Prisma's exit code is propagated.

param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('dev', 'deploy', 'status')]
    [string]$Command
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$EnvFile = Join-Path $ProjectRoot '.env'

if (-not (Test-Path -Path $EnvFile -PathType Leaf)) {
    throw "Missing .env file at '$EnvFile'. Create it from .env.example and add MIGRATION_DATABASE_URL before running migrations."
}

# Read .env via dotenv without printing secrets to stdout/stderr.
# dotenv.parse() does not mutate process.env; values are captured in PowerShell
# variables only (never written to the console).
$ReadEnvScript = @'
const fs = require('fs');
const path = require('path');
const dotenv = require(path.join(process.env.PROJECT_ROOT, 'node_modules', 'dotenv'));
const parsed = dotenv.parse(fs.readFileSync(path.join(process.env.PROJECT_ROOT, '.env'), 'utf8'));
process.stdout.write(JSON.stringify({
    MIGRATION_DATABASE_URL: parsed.MIGRATION_DATABASE_URL ?? '',
    DATABASE_URL: parsed.DATABASE_URL ?? ''
}));
'@

$env:PROJECT_ROOT = $ProjectRoot
$EnvJson = & node -e $ReadEnvScript
if ($LASTEXITCODE -ne 0) {
    throw 'Failed to read .env with dotenv.'
}

$EnvValues = $EnvJson | ConvertFrom-Json
$MigrationUrl = $EnvValues.MIGRATION_DATABASE_URL
$OriginalDbUrl = $env:DATABASE_URL   # existing runtime environment value (may be $null)
$HadOriginalDbUrl = $OriginalDbUrl -ne $null

if ([string]::IsNullOrWhiteSpace($MigrationUrl)) {
    throw "MIGRATION_DATABASE_URL is missing or empty in '$EnvFile'. Add it before running migrations (uses the dedicated postgres migration role)."
}

# Temporarily switch DATABASE_URL to the migration credential.
$env:DATABASE_URL = $MigrationUrl

try {
    # Invoke Prisma using the migration credential. The URL is passed through
    # the environment (not as a command-line argument) so it is not visible in
    # process arguments or command logs.
    & npx prisma migrate $Command
    $ExitCode = $LASTEXITCODE
} finally {
    # Always restore the original DATABASE_URL, even on failure or interruption.
    if ($HadOriginalDbUrl) {
        $env:DATABASE_URL = $OriginalDbUrl
    } else {
        $env:DATABASE_URL = $null
    }
}

exit $ExitCode

# vibeplace: install and day-to-day commands for Windows.
# Started by install.cmd and vibeplace.cmd. Works with the PowerShell that ships with Windows.
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Roles = @("user", "moderator", "global_moderator", "admin")
$NodeImage = "node:22-alpine"
$DbShell = 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb -uroot vibeplace -N -B'

# A step header. During install the steps are numbered ([2/4] ...).
$script:Steps = 0
$script:Step = 0
function Say($text) {
	if ($script:Steps -gt 0) { $script:Step++; $text = "[$($script:Step)/$($script:Steps)] $text" }
	Write-Host ""
	Write-Host "==> " -ForegroundColor Cyan -NoNewline
	Write-Host $text -ForegroundColor White
}
function Ok($text) { Write-Host "ok " -ForegroundColor Green -NoNewline; Write-Host $text }

# A green frame around a title and the site address.
function Show-Box($title, $url) {
	$width = [Math]::Max($title.Length, $url.Length)
	$bar = "+" + ("-" * ($width + 4)) + "+"
	Write-Host ""
	Write-Host $bar -ForegroundColor Green
	Write-Host "|  " -ForegroundColor Green -NoNewline; Write-Host $title.PadRight($width) -ForegroundColor White -NoNewline; Write-Host "  |" -ForegroundColor Green
	Write-Host "|  " -ForegroundColor Green -NoNewline; Write-Host $url.PadRight($width) -ForegroundColor Cyan -NoNewline; Write-Host "  |" -ForegroundColor Green
	Write-Host $bar -ForegroundColor Green
}
function Fail($text) { Write-Host $text -ForegroundColor Red; exit 1 }
function Check($what) { if ($LASTEXITCODE -ne 0) { Fail "$what failed. Nothing else was done." } }

function Need-Docker {
	if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
		Write-Host "Docker Desktop is not installed. vibeplace runs inside Docker." -ForegroundColor Yellow
		if (Get-Command winget -ErrorAction SilentlyContinue) {
			$answer = Read-Host "Install Docker Desktop now with winget? (y/n)"
			if ($answer -match "^(y|yes)$") {
				winget install --id Docker.DockerDesktop -e --accept-source-agreements --accept-package-agreements
				Write-Host ""
				Write-Host "Restart Windows, start Docker Desktop once, then run install.cmd again."
				exit 0
			}
		}
		Fail "Install Docker Desktop from https://www.docker.com/products/docker-desktop/ , start it, then run install.cmd again."
	}
	docker info *> $null
	if ($LASTEXITCODE -ne 0) { Fail "Docker Desktop is installed but not running. Start Docker Desktop, wait until it says it is running, then try again." }
}

function Need-Settings {
	if (-not ((Test-Path .env) -and (Test-Path app.env))) { Fail "Not set up yet. Run install.cmd first." }
}

function Read-Setting($file, $key) {
	$line = Get-Content $file | Where-Object { $_ -match "^$key=" } | Select-Object -Last 1
	if ($null -eq $line) { return "" }
	return ($line -replace "^$key=", "").Trim('"')
}

function Site-Url { Read-Setting "app.env" "EXTERNAL_URL" }

function Run-Wizard($extra) {
	$mount = "${Root}:/work"
	# The wizard prints colours when its output ends on this console.
	$env:FORCE_COLOR = if ([Console]::IsOutputRedirected) { "0" } else { "1" }
	if ($extra -contains "--defaults" -or $env:VIBEPLACE_ANSWERS) {
		docker run --rm -e VIBEPLACE_ANSWERS -e VIBEPLACE_STEP -e NO_COLOR -e FORCE_COLOR -v $mount -w /work $NodeImage node installer/wizard.mjs @extra
	} elseif ([Console]::IsInputRedirected) {
		# Answers from a pipe or a file.
		docker run --rm -i -e VIBEPLACE_STEP -e NO_COLOR -e FORCE_COLOR -v $mount -w /work $NodeImage node installer/wizard.mjs @extra
	} else {
		docker run --rm -it -e VIBEPLACE_STEP -e NO_COLOR -e FORCE_COLOR -v $mount -w /work $NodeImage node installer/wizard.mjs @extra
	}
	Check "Setup"
}

function Run-Sql($sql) { $sql | docker compose exec -T db sh -c $DbShell }

function Test-Healthy {
	$id = docker compose ps -q app
	if (-not $id) { return $false }
	return (docker inspect -f "{{.State.Health.Status}}" $id 2>$null) -eq "healthy"
}

function Wait-Healthy {
	if ([Console]::IsOutputRedirected) {
		Write-Host "Waiting for the site to start" -NoNewline
		for ($i = 0; $i -lt 60; $i++) {
			if (Test-Healthy) { Write-Host " ready."; return }
			Write-Host "." -NoNewline
			Start-Sleep -Seconds 3
		}
		Write-Host ""
	} else {
		# A spinner that walks through the logo colours; the site is checked every 3 seconds.
		$frames = "|", "/", "-", "\"
		$colors = "Magenta", "DarkMagenta", "Blue", "DarkCyan", "Cyan", "Green"
		$blank = "`r" + (" " * 40) + "`r"
		for ($i = 0; $i -lt 720; $i++) {
			if (($i % 12) -eq 0 -and (Test-Healthy)) { Write-Host $blank -NoNewline; Ok "The site is ready."; return }
			Write-Host "`r$($frames[$i % 4])" -ForegroundColor $colors[[Math]::Floor($i / 2) % 6] -NoNewline
			Write-Host " Waiting for the site to start" -NoNewline
			Start-Sleep -Milliseconds 250
		}
		Write-Host $blank -NoNewline
	}
	Fail "The site did not start. Run: vibeplace.cmd logs"
}

function Do-Build { Say "Building vibeplace (the first time takes 5 to 15 minutes)"; docker compose build app share; Check "The build" }

function Do-Migrate {
	Say "Preparing the database"
	docker compose up -d db; Check "Starting the database"
	docker compose run --rm tools node dist/scripts/setup.js --yes; Check "Preparing the database"
}

function Do-Start { Need-Settings; docker compose up -d; Check "Starting"; Wait-Healthy; Write-Host "Open " -NoNewline; Write-Host (Site-Url) -ForegroundColor Cyan }

function Do-Install($extra) {
	$env:VIBEPLACE_STEP = "1/4"
	Run-Wizard $extra
	$env:VIBEPLACE_STEP = $null
	$script:Steps = 4
	$script:Step = 1
	Do-Build
	Do-Migrate
	Say "Starting the site"
	docker compose up -d; Check "Starting"
	Wait-Healthy
	$script:Steps = 0
	Show-Box "vibeplace is running" (Site-Url)
	Write-Host ""
	Write-Host "Open the address and create your account. Then make yourself an admin:"
	Write-Host ""
	Write-Host "    vibeplace.cmd promote YOUR_NAME admin" -ForegroundColor Yellow
	Write-Host ""
	Write-Host "More: README.md and the docs folder."
}

function Do-Backup {
	Need-Settings
	$stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd_HHmmss")
	$dir = Join-Path $Root "backups\$stamp"
	New-Item -ItemType Directory -Force $dir | Out-Null
	Say "Backup to backups\$stamp"
	docker compose up -d db; Check "Starting the database"
	# The dump is written inside a container: Windows PowerShell would damage binary data in a pipe.
	$dump = 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD mariadb-dump -h db -uroot --single-transaction --quick --routines vibeplace | gzip > /backup/database.sql.gz'
	docker compose run --rm --no-deps -T -v "${dir}:/backup" db sh -c $dump; Check "The database backup"
	docker compose run --rm --no-deps -T -v "${dir}:/backup" --user root tools tar -C /archive -cf /backup/archive.tar .; Check "The archive backup"
	docker compose run --rm --no-deps -T -v "${dir}:/backup" --user root tools tar -C /shares -cf /backup/shares.tar .; Check "The share codes backup"
	Copy-Item .env, app.env $dir
	Write-Host "Done. The folder holds your secret keys: keep it private."
}

function Do-Restore($folder) {
	Need-Settings
	if (-not $folder -or -not (Test-Path (Join-Path $folder "database.sql.gz"))) { Fail "Usage: vibeplace.cmd restore backups\<folder>" }
	$dir = (Resolve-Path $folder).Path
	Write-Host "This REPLACES the current database and archive with $folder."
	if ((Read-Host "Type RESTORE to continue") -cne "RESTORE") { Fail "Nothing was changed." }
	docker compose stop app
	docker compose up -d db; Check "Starting the database"
	$load = 'gunzip -c /backup/database.sql.gz | MYSQL_PWD=$MARIADB_ROOT_PASSWORD mariadb -h db -uroot vibeplace'
	docker compose run --rm --no-deps -T -v "${dir}:/backup" db sh -c $load; Check "The database restore"
	if (Test-Path (Join-Path $dir "archive.tar")) {
		docker compose run --rm --no-deps -T -v "${dir}:/backup" --user root tools sh -c 'find /archive -mindepth 1 -delete; tar -C /archive -xf /backup/archive.tar; chown -R node:node /archive'
		Check "The archive restore"
	}
	if (Test-Path (Join-Path $dir "shares.tar")) {
		docker compose run --rm --no-deps -T -v "${dir}:/backup" --user root tools sh -c 'find /shares -mindepth 1 -delete; tar -C /shares -xf /backup/shares.tar; chown -R node:node /shares'
		Check "The share codes restore"
	}
	Write-Host "The settings files of the backup are in $folder (.env, app.env). Copy them back if the keys changed."
	Do-Start
}

function Do-Promote($name, $role) {
	Need-Settings
	if (-not $name -or ($Roles -notcontains $role)) { Fail "Usage: vibeplace.cmd promote <player name> <role>   Roles: $($Roles -join ', ')" }
	$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($name))
	$match = "id > 0 AND CAST(name AS BINARY) = FROM_BASE64('$encoded')"
	$found = Run-Sql "SELECT COUNT(*) FROM User WHERE $match;"
	if ("$found".Trim() -ne "1") { Fail "No player is named `"$name`". Names are case-sensitive; check the name on the site." }
	Run-Sql "UPDATE User SET role='$role' WHERE $match;" | Out-Null
	Write-Host "$name is now: $role"
}

function Do-Uninstall {
	Write-Host "This DELETES the site: database, archive and settings. Backups in the backups folder stay."
	if ((Read-Host "Type DELETE to continue") -cne "DELETE") { Fail "Nothing was changed." }
	docker compose --profile http --profile https --profile tunnel --profile tools down --volumes --remove-orphans
	docker image rm vibeplace-app:local vibeplace-share:local *> $null
	Remove-Item .env, app.env -ErrorAction SilentlyContinue
	Write-Host "Removed. Delete this folder to remove the files too."
}

function Show-Usage {
	Write-Host @"
Usage: vibeplace.cmd <command>

  start | stop | restart     run or stop the site
  status                     what is running
  logs                       follow the server log (Ctrl+C to leave)
  setup                      ask the setup questions again, then: restart
  rebuild                    build again after a name or logo change, then restart
  update                     new version: backup, build, database upgrade, restart
  backup                     save database, archive, share codes and settings to the backups folder
  restore <folder>           put a backup back
  promote <name> <role>      roles: user, moderator, global_moderator, admin
  staff                      list moderators and admins
  regions                    download city names for the regional leaderboards
  run <command...>           run a command in the server image (operator scripts)
  uninstall                  delete the site and its data
"@
}

$command = if ($args.Count -gt 0) { $args[0] } else { "help" }
$rest = @(); if ($args.Count -gt 1) { $rest = @($args[1..($args.Count - 1)]) }
if ($command -in @("help", "-h", "--help")) { Show-Usage; exit 0 }
Need-Docker
switch ($command) {
	"install" { Do-Install $rest }
	"setup" { Run-Wizard $rest; Write-Host "Run: vibeplace.cmd restart   to use the new settings." }
	"start" { Do-Start }
	"stop" { Need-Settings; docker compose stop }
	"restart" { Need-Settings; docker compose up -d --force-recreate; Check "Restart"; Wait-Healthy }
	"status" { docker compose ps }
	"logs" { docker compose logs -f --tail 100 app }
	"rebuild" { Need-Settings; Do-Build; docker compose up -d; Check "Starting"; Wait-Healthy }
	"update" {
		Need-Settings
		if ((Test-Path .git) -and (Get-Command git -ErrorAction SilentlyContinue)) { Say "Downloading the new version"; git pull --ff-only; Check "The download" }
		Do-Backup; Do-Build; Do-Migrate
		docker compose up -d; Check "Starting"; Wait-Healthy
		Say "Updated."
	}
	"backup" { Do-Backup }
	"restore" { Do-Restore $rest[0] }
	"promote" { Do-Promote $rest[0] $rest[1] }
	"staff" { Need-Settings; Run-Sql "SELECT CONCAT(role, '  ', name) FROM User WHERE role IN ('moderator','global_moderator','admin') ORDER BY role, name;" }
	"regions" { Need-Settings; docker compose up -d db; docker compose run --rm tools npx tsx scripts/setup.ts }
	"run" { Need-Settings; docker compose run --rm tools @rest }
	"uninstall" { Do-Uninstall }
	default { Show-Usage; exit 1 }
}

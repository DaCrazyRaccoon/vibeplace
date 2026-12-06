# vibeplace: install and day-to-day commands for Windows.
# Started by install.cmd and vibeplace.cmd. Works with the PowerShell that ships with Windows.
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Roles = @("user", "moderator", "global_moderator", "admin", "owner")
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
function Warn($text) { Write-Host "!! " -ForegroundColor Yellow -NoNewline; Write-Host $text }

# A problem the person can act on: what happened, why, what to do, and a code
# that docs\troubleshooting.md lists.
# What an update in progress does before the script stops (Stop-Update).
$script:OnStop = $null
function Invoke-StopHook {
	if ($script:OnStop) { $hook = $script:OnStop; $script:OnStop = $null; & $hook }
}

function Stop-With($code, $what, $why, $fix) {
	Write-Host ""
	Write-Host "xx $what" -ForegroundColor Red
	Write-Host "   Why:  $why"
	Write-Host "   Fix:  $fix"
	Write-Host "   Code: $code  (docs\troubleshooting.md, `"Error codes`")"
	Invoke-StopHook
	exit 1
}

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
function Fail($text) { Write-Host $text -ForegroundColor Red; Invoke-StopHook; exit 1 }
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
		Stop-With "VP-DOCKER-MISSING" "Docker Desktop is not installed." "vibeplace runs inside Docker." "Install Docker Desktop from https://www.docker.com/products/docker-desktop/ , start it once, then start install.cmd again."
	}
	docker info *> $null
	if ($LASTEXITCODE -ne 0) {
		$desktop = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
		if (-not (Test-Path $desktop)) { Stop-With "VP-DOCKER-STOPPED" "Docker is installed but not running." "Docker did not answer." "Start Docker, wait until it says it is running, then try again." }
		Write-Host "Docker Desktop is not running. Starting it (this can take a few minutes)" -NoNewline
		Start-Process $desktop
		$started = $false
		for ($i = 0; $i -lt 60 -and -not $started; $i++) {
			Start-Sleep -Seconds 3
			Write-Host "." -NoNewline
			docker info *> $null
			$started = $LASTEXITCODE -eq 0
		}
		Write-Host ""
		if (-not $started) { Stop-With "VP-DOCKER-STOPPED" "Docker Desktop did not start within 3 minutes." "It may be waiting for you: a first-time setup, a licence question or a WSL update." "Open Docker Desktop, answer what it asks, wait until it says it is running, then try again." }
		Ok "Docker Desktop is running."
	}
	docker compose version *> $null
	if ($LASTEXITCODE -ne 0) { Stop-With "VP-COMPOSE-MISSING" "This Docker has no Compose (version 2)." "vibeplace starts its parts with Compose, which every current Docker Desktop includes." "Update Docker Desktop: https://www.docker.com/products/docker-desktop/" }
	$engine = "$(docker version --format '{{.Server.Version}}' 2>$null)"
	if ($engine -match "^(\d+)\." -and [int]$Matches[1] -lt 20) { Stop-With "VP-DOCKER-OLD" "Docker $engine is too old." "vibeplace needs Docker 20.10 or newer." "Update Docker Desktop: https://www.docker.com/products/docker-desktop/" }
	if ("$(docker info --format '{{.OSType}}' 2>$null)" -ne "linux") { Stop-With "VP-WINDOWS-CONTAINERS" "Docker Desktop is set to Windows containers." "vibeplace is made of Linux containers." "Right-click the Docker icon near the clock and choose: Switch to Linux containers." }
}

# Files the build needs. A broken download or a half-extracted ZIP stops here.
$RequiredFiles = "compose.yml", "docker\Dockerfile", "docker\share.Dockerfile", "docker\Caddyfile", "installer\wizard.mjs", "share\server.mjs", "server\package.json", "server\prisma\schema.prisma", "web\package.json", "web\index.html"
function Need-Files {
	$missing = @($RequiredFiles | Where-Object { -not (Test-Path (Join-Path $Root $_)) })
	if ($missing.Count -gt 0) { Stop-With "VP-FILES" "This copy of vibeplace is incomplete." "These files are missing: $($missing -join ', '). The download or the extraction did not finish." "Download vibeplace again and extract the whole ZIP before you start install.cmd." }
}

function Project-Name {
	$name = ""
	if (Test-Path .env) { $name = Read-Setting ".env" "COMPOSE_PROJECT_NAME" }
	if ($name) { return $name }
	return "vibeplace"
}

# Checks before an install. Nothing is changed yet.
# A site made from another folder that still exists is another copy. A folder that
# is gone means this one was moved or renamed: that is fine.
function Test-OneCopy {
	$other = @(docker ps -a --filter "label=com.docker.compose.project=$(Project-Name)" --format '{{.Label \"com.docker.compose.project.working_dir\"}}')[0]
	if ($other -and ($other.TrimEnd("\") -ne $Root.TrimEnd("\")) -and (Test-Path -LiteralPath $other)) {
		Stop-With "VP-OTHER-FOLDER" "vibeplace is already installed from another folder." "A site made from $other is on this computer, and two copies cannot share one name." "Use that folder. To move here instead: run vibeplace.cmd uninstall there first (make a backup before)."
	}
}

function Test-Install {
	Need-Files
	$name = Project-Name
	Test-OneCopy
	if (-not (Test-Path .env)) {
		docker volume inspect "${name}_db-data" *> $null
		if ($LASTEXITCODE -eq 0) {
			Stop-With "VP-SETTINGS-LOST" "A database of an earlier install exists, but its settings are gone." "The file .env held the database password. Without it the old database cannot be opened." "Put .env and app.env back (every backup folder has them). To throw the old data away: vibeplace.cmd uninstall, then install again."
		}
	} else {
		Ok "An install was found in this folder. Your earlier answers are the defaults, and your data is kept."
	}
	$memory = 0
	[void][long]::TryParse("$(docker info --format '{{.MemTotal}}' 2>$null)", [ref]$memory)
	if ($memory -gt 0 -and $memory -lt 1900000000) { Warn "Docker has less than 2 GB of memory. The build may stop. Raise it in Docker Desktop > Settings > Resources." }
}

# The ports the site will listen on must be free, unless the site itself holds them.
function Test-Ports {
	if (docker ps -q --filter "name=^$(Project-Name)-front") { return }
	$ports = if ((Read-Setting ".env" "COMPOSE_PROFILES") -match "https") { 80, 443 } else { @([int](Read-Setting ".env" "HTTP_PORT")) }
	foreach ($port in $ports) {
		$client = New-Object Net.Sockets.TcpClient
		try {
			$busy = $client.ConnectAsync("127.0.0.1", $port).Wait(700) -and $client.Connected
		} catch { $busy = $false } finally { $client.Close() }
		if ($busy) { Stop-With "VP-PORT" "Port $port is already in use." "Another program on this computer listens on that port." "Stop that program, or run vibeplace.cmd setup and pick another port." }
	}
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
	docker image inspect $NodeImage *> $null
	if ($LASTEXITCODE -ne 0) {
		docker pull $NodeImage
		if ($LASTEXITCODE -ne 0) { Stop-With "VP-NETWORK" "Could not download from Docker Hub." "The computer did not reach the internet, or Docker Hub limits downloads from your address for a while." "Check the connection and run this again. If it says `"too many requests`", wait an hour." }
	}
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
	if ($LASTEXITCODE -eq 130) { Write-Host ""; Warn "Setup was cancelled. Nothing was changed."; exit 130 }
	if ($LASTEXITCODE -ne 0) { Stop-With "VP-SETUP" "The setup questions did not finish." "See the line above." "Run this again. If the folder is read-only (inside a ZIP, or a protected folder), move vibeplace to a normal folder such as Documents." }
}

function Run-Sql($sql) { $sql | docker compose exec -T db sh -c $DbShell }

function Test-Healthy {
	$id = docker compose ps -q app
	if (-not $id) { return $false }
	return (docker inspect -f "{{.State.Health.Status}}" $id 2>$null) -eq "healthy"
}

# How long a start may take, in seconds.
$StartWait = 180
if ($env:VIBEPLACE_START_WAIT) { $StartWait = [int]$env:VIBEPLACE_START_WAIT }

# Waits until the site answers. When it does not: the last log lines, and $false.
function Wait-Ready {
	if ([Console]::IsOutputRedirected) {
		Write-Host "Waiting for the site to start" -NoNewline
		for ($i = 0; $i -lt [Math]::Floor($StartWait / 3); $i++) {
			if (Test-Healthy) { Write-Host " ready."; return $true }
			Write-Host "." -NoNewline
			Start-Sleep -Seconds 3
		}
		Write-Host ""
	} else {
		# A spinner that walks through the logo colours; the site is checked every 3 seconds.
		$frames = "|", "/", "-", "\"
		$colors = "Magenta", "DarkMagenta", "Blue", "DarkCyan", "Cyan", "Green"
		$blank = "`r" + (" " * 40) + "`r"
		for ($i = 0; $i -lt $StartWait * 4; $i++) {
			if (($i % 12) -eq 0 -and (Test-Healthy)) { Write-Host $blank -NoNewline; Ok "The site is ready."; return $true }
			Write-Host "`r$($frames[$i % 4])" -ForegroundColor $colors[[Math]::Floor($i / 2) % 6] -NoNewline
			Write-Host " Waiting for the site to start" -NoNewline
			Start-Sleep -Milliseconds 250
		}
		Write-Host $blank -NoNewline
	}
	Write-Host ""
	Write-Host "Last lines of the server log:"
	cmd /c "docker compose logs --tail 12 --no-log-prefix app 2>&1" | Out-Host
	return $false
}

function Wait-Healthy {
	if (Wait-Ready) { return }
	Stop-With "VP-START" "The site did not start within 3 minutes." "The server did not report ready. The log lines above usually name the reason." "Run vibeplace.cmd logs for the full log, fix what it names, then vibeplace.cmd start."
}

function Do-Build { Say "Building vibeplace (the first time takes 5 to 15 minutes)"; docker compose build app share
	if ($LASTEXITCODE -ne 0) { Find-BuildProblem }
}

# After a failed build: find the usual causes without asking the person to read the build output.
function Find-BuildProblem {
	# The disk first: on a full disk every other check fails too.
	$probe = @(cmd /c "docker run --rm $NodeImage df -Pk / 2>&1")
	$free = 0
	if ($probe.Count -ge 2) { [void][long]::TryParse(("$($probe[1])" -split "\s+")[3], [ref]$free) }
	if ((($probe -join "`n") -match "no space left") -or ($free -gt 0 -and $free -lt 1500000)) { Stop-With "VP-DISK" "The disk is full." "Docker has less than 1.5 GB left; the build needs about 3 GB." "Free some space (Docker Desktop > Troubleshoot > Clean / Purge data, or: docker system prune), then run this again." }
	docker run --rm $NodeImage wget -q -T 10 -O /dev/null https://registry.npmjs.org/ *> $null
	if ($LASTEXITCODE -ne 0) { Stop-With "VP-NETWORK" "The build could not download what it needs." "The internet connection dropped, or a firewall blocks Docker." "Check the connection and run this again: it continues where it stopped." }
	$memory = 0
	[void][long]::TryParse("$(docker info --format '{{.MemTotal}}' 2>$null)", [ref]$memory)
	if ($memory -gt 0 -and $memory -lt 1900000000) { Stop-With "VP-MEMORY" "The build ran out of memory." "Docker has less than 2 GB of memory." "Raise it in Docker Desktop > Settings > Resources, then run this again." }
	docker run --rm -v "${Root}:/probe:ro" $NodeImage ls /probe/compose.yml *> $null
	if ($LASTEXITCODE -ne 0) { Stop-With "VP-FOLDER" "Docker cannot read this folder." "The folder is protected or not shared with Docker ($Root)." "Move vibeplace to a normal folder such as Documents or Downloads, then start install.cmd again." }
	Stop-With "VP-BUILD" "The build stopped." "The lines above name the step that failed (look for ERROR)." "Run this again: it continues where it stopped. If it stops at the same step, see docs\troubleshooting.md."
}

# True when nobody has an account: the database holds nothing worth keeping.
function Test-DatabaseUnused {
	$out = "$(Run-Sql 'SELECT COUNT(*) FROM User WHERE id > 0;' 2>&1)".Trim()
	return ($out -eq "0" -or $out -match "doesn't exist")
}

function Invoke-Migrations {
	cmd /c "docker compose run --rm tools node dist/scripts/setup.js --yes 2>&1" | Tee-Object -Variable lines | Out-Host
	$script:MigrationLog = $lines -join "`n"
	return $LASTEXITCODE -eq 0
}

# Starts every part and waits until the site answers.
# Every way of reaching the site, to address containers of a way that is not chosen now.
$AllWays = @("--profile", "http", "--profile", "https", "--profile", "tunnel")

# After setup changed how the site is reached: remove the containers of the old way.
function Remove-Unused {
	$profiles = "$(Read-Setting ".env" "COMPOSE_PROFILES")" -split ","
	$unused = @()
	if ($profiles -notcontains "http") { $unused += "front" }
	if ($profiles -notcontains "https") { $unused += "front-https" }
	if ($profiles -notcontains "tunnel") { $unused += "cloudflared" }
	if ($unused.Count -gt 0) { docker compose @AllWays rm -sf @unused *> $null }
}

# What a running site still needs from the person before others can open it.
function Show-AccessNotes {
	$profiles = "$(Read-Setting ".env" "COMPOSE_PROFILES")" -split ","
	if ($profiles -contains "tunnel") {
		if (-not (Read-Setting ".env" "TUNNEL_TOKEN")) { Warn "No tunnel token yet: nobody can reach the site. Add TUNNEL_TOKEN to .env (docs\cloudflare-tunnel.md), then: vibeplace.cmd restart" }
	} elseif ($profiles -contains "https") {
		Write-Host "The first visit can take a minute while the certificate is made. A certificate error means the"
		Write-Host "domain does not point to this computer yet, or ports 80 and 443 are closed (docs\troubleshooting.md)."
	}
}

function Start-Stack {
	cmd /c "docker compose up -d 2>&1" | Tee-Object -Variable lines | Out-Host
	if ($LASTEXITCODE -ne 0) {
		# A front container whose port was refused would start without its port next time.
		cmd /c "docker compose --profile http --profile https rm -sf front front-https >nul 2>&1"
		if (($lines -join "`n") -match "port is already allocated|address already in use|ports are not available") {
			Stop-With "VP-PORT" "A port the site needs is already in use." "Another program on this computer listens on it (the line above names the port)." "Stop that program, or run vibeplace.cmd setup and pick another port."
		}
		Stop-With "VP-START" "The site could not be started." "The lines above show what Docker refused." "Fix what they name, then run vibeplace.cmd start."
	}
	Wait-Healthy
	Show-AccessNotes
}

function Do-Migrate {
	Say "Preparing the database"
	docker compose up -d db
	if ($LASTEXITCODE -ne 0) { Stop-With "VP-DATABASE" "The database did not start." "See the lines above." "Run: docker compose logs db   and fix what it names." }
	if (Invoke-Migrations) { return }
	if ($script:MigrationLog -match "P3009|failed migrations" -and (Test-DatabaseUnused)) {
		Warn "An earlier install stopped while the database was being created. Nobody has an account yet, so the database is created again from empty."
		docker compose rm -sf db *> $null
		docker volume rm "$(Project-Name)_db-data" *> $null
		docker compose up -d db
		if (Invoke-Migrations) { return }
	}
	$text = $script:MigrationLog
	if ($text -match "P3009|failed migrations") { Stop-With "VP-DATABASE-UPGRADE" "The database upgrade stopped half-way." "An earlier upgrade step failed, and the database takes no new steps until that is settled. The data of your players is still there." "Put the last backup back (vibeplace.cmd restore backups\<folder>), then run the update again. Help: docs\troubleshooting.md." }
	if ($text -match "P1000|Access denied for user") { Stop-With "VP-DATABASE-PASSWORD" "The database refused the password." "The passwords in .env are not the ones this database was created with: the file was replaced or edited." "Put the original .env back (every backup folder has it). For a site without data: vibeplace.cmd uninstall, then install again." }
	if ($text -match "P1001|Can't reach database") { Stop-With "VP-DATABASE" "The database did not answer." "It is still starting, or it stopped." "Wait a minute and run this again. If it repeats: docker compose logs db" }
	Stop-With "VP-DATABASE" "Preparing the database failed." "The lines above show the error." "Run this again. If it repeats, see docs\troubleshooting.md."
}

function Do-Stop { Need-Settings; docker compose @AllWays stop; Ok "Stopped. Your data is kept. Start again with: vibeplace.cmd start" }
function Do-Restart { Need-Settings; Test-OneCopy; Remove-Unused; docker compose up -d --force-recreate; Check "Restart"; Wait-Healthy; Show-AccessNotes }
function Do-Start { Need-Settings; Test-OneCopy; Remove-Unused; Test-Ports; Start-Stack; Write-Host "Open " -NoNewline; Write-Host (Site-Url) -ForegroundColor Cyan }

function Do-Install($extra) {
	Test-Install
	$env:VIBEPLACE_STEP = "1/4"
	Run-Wizard $extra
	$env:VIBEPLACE_STEP = $null
	Remove-Unused
	Test-Ports
	$script:Steps = 4
	$script:Step = 1
	Do-Build
	Do-Migrate
	Say "Starting the site"
	Start-Stack
	$script:Steps = 0
	Show-Box "vibeplace is running" (Site-Url)
	Write-Host ""
	Write-Host "Open the address and create your account. Then make yourself the owner:"
	Write-Host ""
	Write-Host "    vibeplace.cmd promote YOUR_NAME owner" -ForegroundColor Yellow
	Write-Host ""
	Write-Host "More: README.md and the docs folder."
	Save-Version
	Show-RegionsOffer $extra
}

# City names (GeoNames) feed the regional leaderboards and the region shown under the map.
# They are an optional download, so the install asks once and never on an unattended run.
function Show-RegionsOffer($extra) {
	$answer = ""
	if ($extra -contains "--defaults" -or $env:VIBEPLACE_ANSWERS -or [Console]::IsInputRedirected) { $answer = "skip" }
	if (-not $answer) {
		Write-Host ""
		$answer = Read-Host "Download city names for the regional leaderboards now? It asks which size next. (y/N)"
	}
	if ($answer -match '^(y|yes)$') {
		docker compose run --rm tools npx tsx scripts/setup.ts
		if ($LASTEXITCODE -ne 0) { Warn "City names were not added. Try again with vibeplace.cmd regions" }
	} else {
		Write-Host ""
		Write-Host "City names for the regional leaderboards are not installed. Add them any time:"
		Write-Host ""
		Write-Host "    vibeplace.cmd regions" -ForegroundColor Yellow
	}
}

# ---- Updating -------------------------------------------------------------------------------
# .vibeplace-version  the version that is installed (version=, commit=)
# .vibeplace-undo     what the last update replaced (backup=, commit=, version=, migrated=)
# The images of the version before are kept as vibeplace-app:previous and vibeplace-share:previous.
$VersionFile = ".vibeplace-version"
$UndoFile = ".vibeplace-undo"
$SavedImages = "vibeplace-app", "vibeplace-share"
$ZipHowTo = "This copy was not made with Git, so it cannot look for a new version itself. To get one: download the new ZIP, unzip it over this folder (your settings, logo and backups stay), then run vibeplace.cmd update."

function Read-State($file, $key) {
	if (Test-Path $file) { return Read-Setting $file $key }
	return ""
}
function Test-GitCopy { return (Test-Path .git) -and [bool](Get-Command git -ErrorAction SilentlyContinue) }

# CHANGELOG.md: one "## <version>" heading per release, newest first.
function Get-ChangelogTop($lines) {
	foreach ($line in $lines) { if ($line -match '^## (.*)$') { return $Matches[1].Trim() } }
	return ""
}
# The releases of a changelog that are newer than version $have (all of them when $have is not in it).
function Get-ChangelogNews($lines, $have) {
	$news = @()
	$show = $false
	foreach ($line in $lines) {
		if ($line -match '^## (.*)$') {
			if ($Matches[1].Trim() -ceq $have) { break }
			$show = $true
		}
		if ($show) { $news += $line }
	}
	return ($news -join "`n").TrimEnd()
}
function Get-FolderVersion {
	if (Test-Path CHANGELOG.md) { return Get-ChangelogTop @(Get-Content CHANGELOG.md) }
	return ""
}

# "2026-12-06 (192ea8c)", or what to call a version nobody recorded.
function Get-VersionLabel($version, $commit, $unknown = "not recorded") {
	$label = "$version"
	if ($commit) { $label = "$label ($($commit.Substring(0, [Math]::Min(7, $commit.Length))))".Trim() }
	if ($label) { return $label }
	return $unknown
}

function Save-Version {
	$commit = ""
	if (Test-GitCopy) { $commit = "$(git rev-parse HEAD 2>$null)".Trim() }
	Set-Content -Path $VersionFile -Value "version=$(Get-FolderVersion)", "commit=$commit" -Encoding ASCII
}

# How many upgrade steps the database has taken. Empty when it cannot be read.
function Get-MigrationCount {
	$out = "$(Run-Sql 'SELECT COUNT(*) FROM _prisma_migrations;' 2>$null)".Trim()
	if ($LASTEXITCODE -ne 0) { return "" }
	return $out
}

# A yes or no question. No question on an unattended run (the same test as Show-RegionsOffer): the answer is yes.
# VIBEPLACE_ASK=1 asks even when the input is not a keyboard (the tests use it).
function Confirm-Step($skip, $question) {
	$answer = ""
	if ([Console]::IsInputRedirected -and -not $env:VIBEPLACE_ASK) { $answer = "y" }
	if ($skip -or $env:VIBEPLACE_ANSWERS) { $answer = "y" }
	if (-not $answer) { $answer = Read-Host "$question (y/N)" }
	return $answer -match '^(y|yes)$'
}

$script:UpdatePhase = ""
$script:UpdateBackup = ""
$script:UpdateFromCommit = ""
$script:UpdateFromVersion = ""
$script:MigrationsBefore = ""
function Write-Undo($migrated) {
	Set-Content -Path $UndoFile -Value "backup=$($script:UpdateBackup)", "commit=$($script:UpdateFromCommit)", "version=$($script:UpdateFromVersion)", "migrated=$migrated" -Encoding ASCII
}

# The code and the images of the version in .vibeplace-undo come back. Data is not touched.
function Restore-PreviousCode {
	$commit = Read-State $UndoFile "commit"
	if ((Test-GitCopy) -and $commit -and ("$(git rev-parse HEAD 2>$null)".Trim() -ne $commit)) {
		# --keep moves the files the update changed and leaves your own edits alone.
		cmd /c "git reset --keep --quiet $commit 2>&1" | Out-Host
		if ($LASTEXITCODE -ne 0) { return $false }
	}
	$saved = $true
	foreach ($name in $SavedImages) {
		docker image inspect "${name}:previous" *> $null
		if ($LASTEXITCODE -ne 0) { $saved = $false; continue }
		docker image tag "${name}:previous" "${name}:local" | Out-Host
		if ($LASTEXITCODE -ne 0) { return $false }
	}
	if (-not $saved) {
		if (-not (Test-GitCopy)) { return $false }
		Say "Building the previous version again"
		docker compose build app share | Out-Host
		if ($LASTEXITCODE -ne 0) { return $false }
	}
	return $true
}

# Runs when an update stops for any reason after the backup.
function Stop-Update {
	$old = Get-VersionLabel $script:UpdateFromVersion $script:UpdateFromCommit "the previous version"
	$migrated = $false
	if ($script:UpdatePhase -in "migrate", "start") {
		$after = Get-MigrationCount
		$migrated = -not ($after -and $after -eq $script:MigrationsBefore)
	}
	Write-Host ""
	if ($migrated) {
		Write-Undo "yes"
		Warn "The update did not work, and the database was already upgraded."
		Write-Host "The previous version was not put back: older code may not work with the upgraded database."
		Write-Host "Backup made before the update: $($script:UpdateBackup)"
		Write-Host "To go back to $old with that backup (what was painted since is lost):"
		Write-Host ""
		Write-Host "    vibeplace.cmd update --undo" -ForegroundColor Yellow
		Write-Host ""
		Write-Host "Or fix what the lines above name and run vibeplace.cmd update again."
		exit 1
	}
	Warn "The update did not work. Going back to $old."
	if (-not (Restore-PreviousCode)) {
		Warn "The files of $old could not be put back. Help: docs\updating.md, `"When an update fails`"."
	} elseif ($script:UpdatePhase -ne "start") {
		Ok "Your site was not touched: it still runs $old."
	} else {
		docker compose up -d
		if ($LASTEXITCODE -eq 0 -and (Wait-Ready)) { Ok "$old is running again." } else { Warn "$old did not start either. Run vibeplace.cmd logs to see why." }
	}
	Remove-Item $UndoFile -ErrorAction SilentlyContinue
	Write-Host "Backup made before the update: $($script:UpdateBackup)"
	exit 1
}

function Undo-Update($skip) {
	if (-not (Test-Path $UndoFile)) { Fail "There is no update to go back from. Nothing was changed." }
	$backup = Read-State $UndoFile "backup"
	$commit = Read-State $UndoFile "commit"
	$version = Read-State $UndoFile "version"
	$migrated = Read-State $UndoFile "migrated"
	$old = Get-VersionLabel $version $commit "the previous version"
	Say "Going back to $old"
	if ($migrated -eq "no") {
		Write-Host "The last update did not change the database, so your data stays as it is."
		if (-not (Confirm-Step $skip "Go back now?")) { Fail "Nothing was changed." }
	} else {
		if (-not $backup -or -not (Test-Path (Join-Path $backup "database.sql.gz"))) { Fail "The backup of the last update ($backup) is missing, and the database was upgraded since. Nothing was changed. Help: docs\updating.md." }
		Write-Host "The last update upgraded the database, so the backup made before it is put back too:"
		Write-Host ""
		Write-Host "    $backup"
		Write-Host ""
		Write-Host "This REPLACES the current database, archive and share codes. What was painted since is lost."
		if ((Read-Host "Type RESTORE to continue") -cne "RESTORE") { Fail "Nothing was changed." }
	}
	if (-not (Restore-PreviousCode)) { Fail "The files of $old could not be put back. Nothing else was changed. Help: docs\updating.md." }
	if ($migrated -ne "no") { Restore-Data (Resolve-Path $backup).Path }
	docker compose up -d
	if ($LASTEXITCODE -ne 0) { Fail "The site could not be started. Run vibeplace.cmd logs to see why." }
	Wait-Healthy
	Set-Content -Path $VersionFile -Value "version=$version", "commit=$commit" -Encoding ASCII
	Remove-Item $UndoFile -ErrorAction SilentlyContinue
	Ok "$old is running again."
	if (-not (Test-GitCopy)) { Write-Host "This folder still holds the files of the newer version." }
}

function Do-Update($extra) {
	Need-Settings
	$check = $false
	$skip = $false
	$undo = $false
	foreach ($arg in $extra) {
		if ($arg -eq "--check") { $check = $true }
		elseif ($arg -in "--yes", "-y", "--defaults") { $skip = $true }
		elseif ($arg -eq "--undo") { $undo = $true }
		else { Fail "Usage: vibeplace.cmd update [--check | --undo] [--yes]" }
	}
	if ($undo) { Undo-Update $skip; return }

	Say "Looking for a new version"
	$haveVersion = Read-State $VersionFile "version"
	$haveCommit = Read-State $VersionFile "commit"
	$git = Test-GitCopy
	$head = ""
	$target = ""
	$newLog = @()
	$same = $false
	if ($git) {
		$head = "$(git rev-parse HEAD 2>$null)".Trim()
		if (-not $head) { Fail "Git could not read this folder. Nothing was changed." }
		cmd /c "git fetch --quiet 2>&1" | Out-Host
		if ($LASTEXITCODE -ne 0) { Fail "Could not look for a new version. Nothing was changed. Check the internet connection and try again." }
		$target = "$(git rev-parse --verify --quiet '@{upstream}' 2>$null)".Trim()
		if (-not $target) { Fail "This Git copy does not follow a branch, so there is nothing to compare it with. Nothing was changed. See docs\updating.md." }
		git merge-base --is-ancestor $target $head
		if ($LASTEXITCODE -eq 0) {
			$target = $head
		} else {
			git merge-base --is-ancestor $head $target
			if ($LASTEXITCODE -ne 0) { Fail "This copy has changes of its own that the new version does not include. Nothing was changed. See docs\updating.md, `"You changed the code`"." }
		}
		$newLog = @(git show "${target}:CHANGELOG.md" 2>$null)
		# No record yet (installed before updates kept one): what is checked out is what runs.
		if (-not $haveCommit) {
			$haveCommit = $head
			if (-not $haveVersion) { $haveVersion = Get-FolderVersion }
		}
		$same = $target -eq $haveCommit
	} elseif (Test-Path CHANGELOG.md) {
		$newLog = @(Get-Content CHANGELOG.md)
	}
	$newVersion = Get-ChangelogTop $newLog
	$news = Get-ChangelogNews $newLog $haveVersion
	if (-not $git -and $haveVersion -and $haveVersion -ceq $newVersion) { $same = $true }

	Write-Host "Installed: $(Get-VersionLabel $haveVersion $haveCommit)"
	if ($same -and $git) {
		Ok "You have the newest version. Nothing was changed."
		return
	}
	if ($same) {
		Write-Host "This folder holds the same version."
		Write-Host ""
		Write-Host $ZipHowTo
		if ($check) { return }
		Write-Host ""
		if (-not (Confirm-Step $skip "Build and restart this version again?")) { Write-Host "Nothing was changed."; return }
	} else {
		if ($git) { Write-Host "Newest:    $(Get-VersionLabel $newVersion $target)" } else { Write-Host "In folder: $(Get-VersionLabel $newVersion '')" }
		if (-not $news) { $news = "(The changelog has no entry for it.)" }
		Write-Host ""
		Write-Host "What is new:"
		Write-Host ""
		Write-Host $news
		Write-Host ""
		if ($check) {
			Write-Host "Nothing was changed. To install it:  vibeplace.cmd update"
			return
		}
		Write-Host "The update makes a backup first. The site is down for a few seconds when it restarts."
		if (-not (Confirm-Step $skip "Update now?")) { Write-Host "Nothing was changed."; return }
	}

	# The backup comes before anything changes.
	Do-Backup
	$script:UpdateBackup = $script:LastBackup
	$script:UpdateFromCommit = $head
	$script:UpdateFromVersion = $haveVersion
	$script:MigrationsBefore = Get-MigrationCount
	foreach ($name in $SavedImages) {
		docker image inspect "${name}:local" *> $null
		if ($LASTEXITCODE -eq 0) { docker image tag "${name}:local" "${name}:previous" }
	}
	Write-Undo "unknown"
	$script:UpdatePhase = "files"
	$script:OnStop = { Stop-Update }
	if ($git -and $target -ne $head) {
		Say "Getting the new files"
		cmd /c "git merge --ff-only --quiet $target 2>&1" | Out-Host
		if ($LASTEXITCODE -ne 0) { Fail "Git could not put the new files in place. If you edited files here, see docs\updating.md." }
	}
	Need-Files
	$script:UpdatePhase = "build"
	Do-Build
	$script:UpdatePhase = "migrate"
	Do-Migrate
	$script:UpdatePhase = "start"
	Say "Starting the new version"
	docker compose up -d
	if ($LASTEXITCODE -ne 0) { Fail "The new version could not be started." }
	if (-not (Wait-Ready)) { Invoke-StopHook; exit 1 }
	$script:OnStop = $null
	$after = Get-MigrationCount
	if ($script:MigrationsBefore -and $after -eq $script:MigrationsBefore) { Write-Undo "no" } else { Write-Undo "yes" }
	Save-Version
	Say "Updated to $(Get-VersionLabel $newVersion (Read-State $VersionFile 'commit') 'the new version')."
	Write-Host "To go back to the version before:  vibeplace.cmd update --undo"
}

$script:LastBackup = ""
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
	$script:LastBackup = "backups\$stamp"
	Write-Host "Done. The folder holds your secret keys: keep it private."
}

function Do-Restore($folder) {
	Need-Settings
	if (-not $folder -or -not (Test-Path (Join-Path $folder "database.sql.gz"))) { Fail "Usage: vibeplace.cmd restore backups\<folder>" }
	$dir = (Resolve-Path $folder).Path
	Write-Host "This REPLACES the current database and archive with $folder."
	if ((Read-Host "Type RESTORE to continue") -cne "RESTORE") { Fail "Nothing was changed." }
	Restore-Data $dir
	Write-Host "The settings files of the backup are in $folder (.env, app.env). Copy them back if the keys changed."
	Do-Start
}

# Puts the database, the archive and the share codes of a backup folder back. The site is stopped first.
function Restore-Data($dir) {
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
}

function Do-Promote($name, $role) {
	Need-Settings
	if (-not $name -or ($Roles -notcontains $role)) { Fail "Usage: vibeplace.cmd promote <player name> <role>   Roles: $($Roles -join ', ')" }
	$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($name))
	$match = "id > 0 AND CAST(name AS BINARY) = FROM_BASE64('$encoded')"
	$found = Run-Sql "SELECT COUNT(*) FROM User WHERE $match;"
	if ("$found".Trim() -ne "1") { Fail "No player is named `"$name`". Names are case-sensitive; check the name on the site." }
	# One owner at a time: the role is given here only, never on the site.
	if ($role -eq "owner") {
		$current = "$(Run-Sql "SELECT name FROM User WHERE role='owner' AND NOT ($match) LIMIT 1;")".Trim()
		if ($current) { Fail "$current is the owner, and there is one owner at a time. First: vibeplace.cmd promote $current admin" }
	}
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

# A numbered menu: vibeplace.cmd with no command (a double-click).
function Show-Menu {
	while ($true) {
		Write-Host ""
		Write-Host "vibeplace  " -ForegroundColor Cyan -NoNewline
		if (Test-Path app.env) { Write-Host (Site-Url) -ForegroundColor Cyan } else { Write-Host "not installed yet: start install.cmd" }
		Write-Host ""
		Write-Host "  1. Start the site"
		Write-Host "  2. Stop the site"
		Write-Host "  3. Restart"
		Write-Host "  4. What is running"
		Write-Host "  5. Back up"
		Write-Host "  6. Update to a new version"
		Write-Host "  7. Open the site in the browser"
		Write-Host "  8. All commands"
		Write-Host "  0. Leave"
		Write-Host ""
		$choice = Read-Host "Type a number"
		# Each choice runs in its own PowerShell, so a failed one comes back to the menu.
		switch ($choice) {
			"1" { & $Self start }
			"2" { & $Self stop }
			"3" { & $Self restart }
			"4" { & $Self status }
			"5" { & $Self backup }
			"6" { & $Self update }
			"7" { if (Test-Path app.env) { Start-Process (Site-Url) } else { Warn "Not installed yet." } }
			"8" { Show-Usage }
			{ $_ -in "0", "q", "" } { return }
			default { Warn "Type a number from 0 to 8." }
		}
	}
}

function Show-Usage {
	Write-Host @"
Usage: vibeplace.cmd <command>      (no command, or a double-click: a menu)

  start | stop | restart     run or stop the site
  status                     what is running
  logs                       follow the server log (Ctrl+C to leave)
  setup                      ask the setup questions again, then: restart
  rebuild                    build again after a name or logo change, then restart
  update                     new version: shows what is new, asks, then backup, build, restart
  update --check             only show what is new
  update --undo              go back to the version before the last update
  backup                     save database, archive, share codes and settings to the backups folder
  restore <folder>           put a backup back
  promote <name> <role>      roles: user, moderator, global_moderator, admin, owner
  staff                      list the owner, admins and moderators
  regions                    download city names for the regional leaderboards
  run <command...>           run a command in the server image (operator scripts)
  uninstall                  delete the site and its data
"@
}

$Self = Join-Path $Root "vibeplace.cmd"
$command = if ($args.Count -gt 0) { $args[0] } elseif ([Console]::IsInputRedirected) { "help" } else { "menu" }
$rest = @(); if ($args.Count -gt 1) { $rest = @($args[1..($args.Count - 1)]) }
if ($command -in @("help", "-h", "--help")) { Show-Usage; exit 0 }
Need-Docker
switch ($command) {
	"install" { Do-Install $rest }
	"setup" { Run-Wizard $rest; Write-Host "Run: vibeplace.cmd restart   to use the new settings." }
	"start" { Do-Start }
	"menu" { Show-Menu }
	"stop" { Do-Stop }
	"restart" { Do-Restart }
	"status" { docker compose ps }
	"logs" { docker compose logs -f --tail 100 app }
	"rebuild" { Need-Settings; Need-Files; Do-Build; docker compose up -d; Check "Starting"; Wait-Healthy }
	"update" { Do-Update $rest }
	"backup" { Do-Backup }
	"restore" { Do-Restore $rest[0] }
	"promote" { Do-Promote $rest[0] $rest[1] }
	"staff" { Need-Settings; Run-Sql "SELECT CONCAT(role, '  ', name) FROM User WHERE role IN ('moderator','global_moderator','admin','owner') ORDER BY FIELD(role,'owner','admin','global_moderator','moderator'), name;" }
	"regions" { Need-Settings; docker compose up -d db; docker compose run --rm tools npx tsx scripts/setup.ts }
	"run" { Need-Settings; docker compose run --rm tools @rest }
	"uninstall" { Do-Uninstall }
	default { Show-Usage; exit 1 }
}

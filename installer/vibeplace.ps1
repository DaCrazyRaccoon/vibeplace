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
function Stop-With($code, $what, $why, $fix) {
	Write-Host ""
	Write-Host "xx $what" -ForegroundColor Red
	Write-Host "   Why:  $why"
	Write-Host "   Fix:  $fix"
	Write-Host "   Code: $code  (docs\troubleshooting.md, `"Error codes`")"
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
function Fail($text) { Write-Host $text -ForegroundColor Red; exit 1 }
function Check($what) { if ($LASTEXITCODE -ne 0) { Fail "$what failed. Nothing else was done." } }

# ---- instances ---------------------------------------------------------
# One computer can hold several instances (docs\instances.md). The default one keeps
# its files in this folder (.env, app.env, backups\), as a single install always did.
# A named one keeps them in instances\<name>\ and has its own Compose project, so
# its containers, network, volumes and images carry its name.
$script:Instance = "default"
$script:EnvFile = ".env"
$script:AppFile = "app.env"
$script:BackupDir = "backups"
$script:NameArg = ""
$script:Dc = @()
$script:DcText = "docker compose"
$script:All = $false
$NameRule = "Use lowercase letters, digits and dashes, at most 32 characters, with a letter or digit first and last."

function Test-Name($name) {
	return ("$name" -cmatch '^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$') -and (@("default", "all") -notcontains "$name")
}

# Every later command works on this instance.
function Select-Instance($name) {
	$script:Instance = "$name"
	if ($script:Instance -eq "default") {
		$script:EnvFile = ".env"; $script:AppFile = "app.env"; $script:BackupDir = "backups"; $script:StampFile = ".prepared"
		$script:NameArg = ""; $script:Dc = @(); $script:DcText = "docker compose"
		$env:BRAND_DIR = $null; $env:SESSION_COOKIE_NAME = $null
		return
	}
	if (-not (Test-Name $name)) { Fail "`"$name`" is not a valid instance name. $NameRule" }
	$script:EnvFile = "instances\$name\.env"
	$script:AppFile = "instances\$name\app.env"
	$script:BackupDir = "instances\$name\backups"
	$script:StampFile = "instances\$name\.prepared"
	$script:NameArg = " --name $name"
	$script:Dc = @("-p", "vibeplace-$name", "--env-file", "instances/$name/.env")
	$script:DcText = "docker compose -p vibeplace-$name --env-file instances/$name/.env"
	# Its own logo folder and login cookie, also for an instance made before these existed
	# (its .env gets the two lines at the next setup).
	$env:BRAND_DIR = "instances/$name/branding"; $env:SESSION_COOKIE_NAME = "j-$name"
	if (Test-Path "instances\$name") { New-Item -ItemType Directory -Force "instances\$name\branding" | Out-Null }
}

# Docker Compose for the chosen instance.
function Dc {
	$flags = $script:Dc
	docker compose @flags @args
}

# A command to show, for the chosen instance: Get-Cmdline "start" -> vibeplace.cmd start --name creative
function Get-Cmdline($text) { return "vibeplace.cmd $text$($script:NameArg)" }

# Every instance that has settings, the default one first.
function Get-InstanceNames {
	$names = @()
	if (Test-Path ".env") { $names += "default" }
	if (Test-Path "instances") {
		foreach ($dir in @(Get-ChildItem "instances" -Directory | Sort-Object Name)) {
			if ((Test-Name $dir.Name) -and (Test-Path (Join-Path $dir.FullName ".env"))) { $names += $dir.Name }
		}
	}
	return $names
}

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
$RequiredFiles = "compose.yml", "docker\Dockerfile", "docker\share.Dockerfile", "docker\Caddyfile", "installer\wizard.mjs", "installer\instances.mjs", "share\server.mjs", "server\package.json", "server\prisma\schema.prisma", "web\package.json", "web\index.html"
function Need-Files {
	$missing = @($RequiredFiles | Where-Object { -not (Test-Path (Join-Path $Root $_)) })
	if ($missing.Count -gt 0) { Stop-With "VP-FILES" "This copy of vibeplace is incomplete." "These files are missing: $($missing -join ', '). The download or the extraction did not finish." "Download vibeplace again and extract the whole ZIP before you start install.cmd." }
}

function Project-Name {
	if ($script:Instance -ne "default") { return "vibeplace-$($script:Instance)" }
	$name = ""
	if (Test-Path .env) { $name = Read-Setting ".env" "COMPOSE_PROJECT_NAME" }
	if ($name) { return $name }
	return "vibeplace"
}

# The running container of one part (app, front, ...) of the chosen instance.
function Get-Running($service) {
	return docker ps -q --filter "label=com.docker.compose.project=$(Project-Name)" --filter "label=com.docker.compose.service=$service"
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
	if (-not (Test-Path $script:EnvFile)) {
		docker volume inspect "${name}_db-data" *> $null
		if ($LASTEXITCODE -eq 0) {
			Stop-With "VP-SETTINGS-LOST" "A database of an earlier install exists, but its settings are gone." "The file $($script:EnvFile) held the database password. Without it the old database cannot be opened." "Put $($script:EnvFile) and $($script:AppFile) back (every backup folder has them). To throw the old data away: $(Get-Cmdline 'uninstall'), then install again."
		}
	} else {
		Ok "An install was found in this folder. Your earlier answers are the defaults, and your data is kept."
	}
	$memory = 0
	[void][long]::TryParse("$(docker info --format '{{.MemTotal}}' 2>$null)", [ref]$memory)
	if ($memory -gt 0 -and $memory -lt 1900000000) { Warn "Docker has less than 2 GB of memory. The build may stop. Raise it in Docker Desktop > Settings > Resources." }
}

# The ports an instance publishes on the computer, from its .env file.
function Get-Ports($file) {
	if ((Read-Setting $file "COMPOSE_PROFILES") -match "https") { return 80, 443 }
	$port = 0
	if ([int]::TryParse((Read-Setting $file "HTTP_PORT"), [ref]$port) -and $port -gt 0) { return @($port) }
	return @()
}

# The ports the site will listen on must be free, unless the site itself holds them.
function Test-Ports {
	$ports = @(Get-Ports $script:EnvFile)
	# No other instance, running or stopped, may have the same port.
	foreach ($other in @(Get-InstanceNames)) {
		if ($other -eq $script:Instance) { continue }
		$file = if ($other -eq "default") { ".env" } else { "instances\$other\.env" }
		$theirs = @(Get-Ports $file)
		foreach ($port in $ports) {
			if ($theirs -contains $port) { Stop-With "VP-PORT" "Port $port belongs to the instance `"$other`"." "Two instances cannot listen on one port." "Run $(Get-Cmdline 'setup') and pick another port." }
		}
	}
	if ((Get-Running "front") -or (Get-Running "front-https")) { return }
	foreach ($port in $ports) {
		$client = New-Object Net.Sockets.TcpClient
		try {
			$busy = $client.ConnectAsync("127.0.0.1", $port).Wait(700) -and $client.Connected
		} catch { $busy = $false } finally { $client.Close() }
		if ($busy) { Stop-With "VP-PORT" "Port $port is already in use." "Another program on this computer listens on that port." "Stop that program, or run $(Get-Cmdline 'setup') and pick another port." }
	}
}

# Ports that a program on this computer holds. The setup wizard runs in a container
# and cannot look itself, so it gets this list and offers the first free port.
function Get-BusyPorts {
	try {
		$ports = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | ForEach-Object { $_.Port } | Sort-Object -Unique)
	} catch { $ports = @() }
	return ($ports -join " ")
}

function Need-Settings {
	if ((Test-Path $script:EnvFile) -and (Test-Path $script:AppFile)) { return }
	if ($script:Instance -ne "default") { Fail "There is no instance named `"$($script:Instance)`". See them with vibeplace.cmd list, or make it with vibeplace.cmd new $($script:Instance)" }
	Fail "Not set up yet. Run install.cmd first."
}

function Read-Setting($file, $key) {
	if (-not (Test-Path $file)) { return "" }
	$line = Get-Content $file | Where-Object { $_ -match "^$key=" } | Select-Object -Last 1
	if ($null -eq $line) { return "" }
	return ($line -replace "^$key=", "").Trim('"')
}

function Site-Url { Read-Setting $script:AppFile "EXTERNAL_URL" }

function Run-Wizard($extra) {
	docker image inspect $NodeImage *> $null
	if ($LASTEXITCODE -ne 0) {
		docker pull $NodeImage
		if ($LASTEXITCODE -ne 0) { Stop-With "VP-NETWORK" "Could not download from Docker Hub." "The computer did not reach the internet, or Docker Hub limits downloads from your address for a while." "Check the connection and run this again. If it says `"too many requests`", wait an hour." }
	}
	$mount = "${Root}:/work"
	$who = @()
	if ($script:Instance -ne "default") { $who = @("--name", $script:Instance) }
	$env:VIBEPLACE_BUSY_PORTS = Get-BusyPorts
	# The wizard prints colours when its output ends on this console.
	$env:FORCE_COLOR = if ([Console]::IsOutputRedirected) { "0" } else { "1" }
	if ($extra -contains "--defaults" -or $env:VIBEPLACE_ANSWERS) {
		docker run --rm -e VIBEPLACE_ANSWERS -e VIBEPLACE_STEP -e VIBEPLACE_BUSY_PORTS -e NO_COLOR -e FORCE_COLOR -v $mount -w /work $NodeImage node installer/wizard.mjs @who @extra
	} elseif ([Console]::IsInputRedirected) {
		# Answers from a pipe or a file.
		docker run --rm -i -e VIBEPLACE_STEP -e VIBEPLACE_BUSY_PORTS -e NO_COLOR -e FORCE_COLOR -v $mount -w /work $NodeImage node installer/wizard.mjs @who @extra
	} else {
		docker run --rm -it -e VIBEPLACE_STEP -e VIBEPLACE_BUSY_PORTS -e NO_COLOR -e FORCE_COLOR -v $mount -w /work $NodeImage node installer/wizard.mjs @who @extra
	}
	if ($LASTEXITCODE -eq 130) { Write-Host ""; Warn "Setup was cancelled. Nothing was changed."; exit 130 }
	if ($LASTEXITCODE -ne 0) { Stop-With "VP-SETUP" "The setup questions did not finish." "See the line above." "Run this again. If the folder is read-only (inside a ZIP, or a protected folder), move vibeplace to a normal folder such as Documents." }
}

function Run-Sql($sql) {
	$flags = $script:Dc
	$sql | docker compose @flags exec -T db sh -c $DbShell
}

function Test-Healthy {
	$id = Dc ps -q app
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
	Write-Host ""
	Write-Host "Last lines of the server log:"
	cmd /c "$($script:DcText) logs --tail 12 --no-log-prefix app 2>&1"
	Stop-With "VP-START" "The site did not start within 3 minutes." "The server did not report ready. The log lines above usually name the reason." "Run $(Get-Cmdline 'logs') for the full log, fix what it names, then $(Get-Cmdline 'start')."
}

function Do-Build { Say "Building vibeplace (the first time takes 5 to 15 minutes)"; Dc build app share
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

# One server image serves every instance. Building it for one instance (new, update --name)
# leaves the others with a server newer than their database, and that server fails on the
# columns it misses. The stamp names the image an instance's database was last prepared for.
function Get-ImageId {
	$image = Read-Setting $script:EnvFile "APP_IMAGE"
	if (-not $image) { $image = "vibeplace-app:local" }
	$id = docker image inspect --format "{{.Id}}" $image 2>$null
	if ($LASTEXITCODE -ne 0) { return "" }
	return "$id".Trim()
}
function Set-Prepared {
	$id = Get-ImageId
	if ($id) { Set-Content -Path $script:StampFile -Value $id -Encoding ascii }
}

# Before a start: upgrade the database when the image is newer than the one it was prepared for.
function Update-Behind {
	$id = Get-ImageId
	if (-not $id) { return }
	$stamp = ""
	if (Test-Path $script:StampFile) { $stamp = "$(Get-Content $script:StampFile -Raw)".Trim() }
	if ($stamp -eq $id) { return }
	Dc up -d db *> $null
	cmd /c "$($script:DcText) run --rm -T tools npx prisma migrate status >nul 2>&1 <nul"
	if ($LASTEXITCODE -eq 0) { Set-Prepared; return }
	Say "The server is newer than this database: upgrading the database first"
	if (-not (Test-DatabaseUnused)) { Do-Backup }
	Do-Migrate
}

function Invoke-Migrations {
	cmd /c "$($script:DcText) run --rm tools node dist/scripts/setup.js --yes 2>&1" | Tee-Object -Variable lines | Out-Host
	$script:MigrationLog = $lines -join "`n"
	return $LASTEXITCODE -eq 0
}

# Starts every part and waits until the site answers.
# Every way of reaching the site, to address containers of a way that is not chosen now.
$AllWays = @("--profile", "http", "--profile", "https", "--profile", "tunnel")

# After setup changed how the site is reached: remove the containers of the old way.
function Remove-Unused {
	$profiles = "$(Read-Setting $script:EnvFile "COMPOSE_PROFILES")" -split ","
	$unused = @()
	if ($profiles -notcontains "http") { $unused += "front" }
	if ($profiles -notcontains "https") { $unused += "front-https" }
	if ($profiles -notcontains "tunnel") { $unused += "cloudflared" }
	if ($unused.Count -gt 0) { Dc @AllWays rm -sf @unused *> $null }
}

# What a running site still needs from the person before others can open it.
function Show-AccessNotes {
	$profiles = "$(Read-Setting $script:EnvFile "COMPOSE_PROFILES")" -split ","
	if ($profiles -contains "tunnel") {
		if (-not (Read-Setting $script:EnvFile "TUNNEL_TOKEN")) { Warn "No tunnel token yet: nobody can reach the site. Add TUNNEL_TOKEN to $($script:EnvFile) (docs\cloudflare-tunnel.md), then: $(Get-Cmdline 'restart')" }
	} elseif ($profiles -contains "https") {
		Write-Host "The first visit can take a minute while the certificate is made. A certificate error means the"
		Write-Host "domain does not point to this computer yet, or ports 80 and 443 are closed (docs\troubleshooting.md)."
	}
}

function Start-Stack {
	cmd /c "$($script:DcText) up -d 2>&1" | Tee-Object -Variable lines | Out-Host
	if ($LASTEXITCODE -ne 0) {
		# A front container whose port was refused would start without its port next time.
		cmd /c "$($script:DcText) --profile http --profile https rm -sf front front-https >nul 2>&1"
		if (($lines -join "`n") -match "port is already allocated|address already in use|ports are not available") {
			Stop-With "VP-PORT" "A port the site needs is already in use." "Another program on this computer listens on it (the line above names the port)." "Stop that program, or run $(Get-Cmdline 'setup') and pick another port."
		}
		Stop-With "VP-START" "The site could not be started." "The lines above show what Docker refused." "Fix what they name, then run $(Get-Cmdline 'start')."
	}
	Wait-Healthy
	Show-AccessNotes
}

function Do-Migrate {
	Say "Preparing the database"
	Dc up -d db
	if ($LASTEXITCODE -ne 0) { Stop-With "VP-DATABASE" "The database did not start." "See the lines above." "Run: $($script:DcText) logs db   and fix what it names." }
	# The server writes the event media as a normal user. A volume first used by an older image belongs to root.
	Dc run --rm --no-deps -T --user root tools chown node:node /event-media *> $null
	if (Invoke-Migrations) { Set-Prepared; return }
	if ($script:MigrationLog -match "P3009|failed migrations" -and (Test-DatabaseUnused)) {
		Warn "An earlier install stopped while the database was being created. Nobody has an account yet, so the database is created again from empty."
		Dc rm -sf db *> $null
		docker volume rm "$(Project-Name)_db-data" *> $null
		Dc up -d db
		if (Invoke-Migrations) { Set-Prepared; return }
	}
	$text = $script:MigrationLog
	if ($text -match "P3009|failed migrations") { Stop-With "VP-DATABASE-UPGRADE" "The database upgrade stopped half-way." "An earlier upgrade step failed, and the database takes no new steps until that is settled. The data of your players is still there." "Put the last backup back ($(Get-Cmdline 'restore') $($script:BackupDir)\<folder>), then run the update again. Help: docs\troubleshooting.md." }
	if ($text -match "P1000|Access denied for user") { Stop-With "VP-DATABASE-PASSWORD" "The database refused the password." "The passwords in $($script:EnvFile) are not the ones this database was created with: the file was replaced or edited." "Put the original $($script:EnvFile) back (every backup folder has it). For a site without data: $(Get-Cmdline 'uninstall'), then install again." }
	if ($text -match "P1001|Can't reach database") { Stop-With "VP-DATABASE" "The database did not answer." "It is still starting, or it stopped." "Wait a minute and run this again. If it repeats: $($script:DcText) logs db" }
	Stop-With "VP-DATABASE" "Preparing the database failed." "The lines above show the error." "Run this again. If it repeats, see docs\troubleshooting.md."
}

function Do-Stop { Need-Settings; Dc @AllWays stop; Ok "Stopped. Your data is kept. Start again with: $(Get-Cmdline 'start')" }
function Do-Restart { Need-Settings; Test-OneCopy; Remove-Unused; Test-Ports; Update-Behind; Dc up -d --force-recreate; Check "Restart"; Wait-Healthy; Show-AccessNotes }
function Do-Start { Need-Settings; Test-OneCopy; Remove-Unused; Test-Ports; Update-Behind; Start-Stack; Write-Host "Open " -NoNewline; Write-Host (Site-Url) -ForegroundColor Cyan }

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
	Write-Host "    vibeplace.cmd promote$($script:NameArg) YOUR_NAME owner" -ForegroundColor Yellow
	Write-Host ""
	Write-Host "More: README.md and the docs folder."
	Show-RegionsOffer $extra
}

# Another instance next to the ones that exist: its own rules, data and port.
function Do-New($extra) {
	if ($script:Instance -eq "default") {
		if ([Console]::IsInputRedirected) { Fail "Usage: vibeplace.cmd new <name>   $NameRule" }
		$name = "$(Read-Host 'Name of the new instance, for example creative')".Trim()
		if (-not (Test-Name $name)) { Fail "`"$name`" is not a valid instance name. $NameRule" }
		Select-Instance $name
	}
	if (Test-Path $script:EnvFile) { Fail "An instance named `"$($script:Instance)`" already exists. Pick another name. To finish an install that stopped: $(Get-Cmdline 'install')" }
	Do-Install (@("--new") + @($extra))
}

# Name, status, port and address of every instance.
function Do-List {
	$names = @(Get-InstanceNames)
	if ($names.Count -eq 0) { Write-Host "No instance yet. Start install.cmd first."; return }
	Write-Host ("{0,-22} {1,-8} {2,-8} {3}" -f "NAME", "STATUS", "PORT", "ADDRESS")
	foreach ($name in $names) {
		Select-Instance $name
		$state = if (Get-Running "app") { "running" } else { "stopped" }
		Write-Host ("{0,-22} {1,-8} {2,-8} {3}" -f $name, $state, (@(Get-Ports $script:EnvFile) -join ","), (Site-Url))
	}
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
		Dc run --rm tools npx tsx scripts/setup.ts
		if ($LASTEXITCODE -ne 0) { Warn "City names were not added. Try again with $(Get-Cmdline 'regions')" }
	} else {
		Write-Host ""
		Write-Host "City names for the regional leaderboards are not installed. Add them any time:"
		Write-Host ""
		Write-Host "    $(Get-Cmdline 'regions')" -ForegroundColor Yellow
	}
}

function Do-Backup {
	Need-Settings
	$stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd_HHmmss")
	$dir = Join-Path $Root "$($script:BackupDir)\$stamp"
	New-Item -ItemType Directory -Force $dir | Out-Null
	Say "Backup to $($script:BackupDir)\$stamp"
	Dc up -d db; Check "Starting the database"
	# The dump is written inside a container: Windows PowerShell would damage binary data in a pipe.
	$dump = 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD mariadb-dump -h db -uroot --single-transaction --quick --routines vibeplace | gzip > /backup/database.sql.gz'
	Dc run --rm --no-deps -T -v "${dir}:/backup" db sh -c $dump; Check "The database backup"
	Dc run --rm --no-deps -T -v "${dir}:/backup" --user root tools tar -C /archive -cf /backup/archive.tar .; Check "The archive backup"
	Dc run --rm --no-deps -T -v "${dir}:/backup" --user root tools tar -C /event-media -cf /backup/event-media.tar .; Check "The event media backup"
	Dc run --rm --no-deps -T -v "${dir}:/backup" --user root tools tar -C /shares -cf /backup/shares.tar .; Check "The share codes backup"
	Copy-Item $script:EnvFile, $script:AppFile $dir
	Write-Host "Done. The folder holds your secret keys: keep it private."
}

# One instance: backup, build, database upgrade, restart. The build reuses every step
# that an earlier build made, so with several instances only the first one takes long.
function Update-One {
	Need-Settings
	Do-Backup; Do-Build; Do-Migrate
	Dc up -d; Check "Starting"; Wait-Healthy
	if ($script:Instance -eq "default") { Say "Updated." } else { Say "Updated the instance `"$($script:Instance)`"." }
}

function Do-Update {
	$names = @()
	if ($script:All) {
		$names = @(Get-InstanceNames)
		if ($names.Count -eq 0) { Fail "Not set up yet. Run install.cmd first." }
	} else { Need-Settings }
	if ((Test-Path .git) -and (Get-Command git -ErrorAction SilentlyContinue)) { Say "Downloading the new version"; git pull --ff-only; Check "The download" }
	Need-Files
	if (-not $script:All) { Update-One; return }
	$failed = @()
	foreach ($name in $names) {
		Say "Instance `"$name`""
		# In its own PowerShell: a problem with one instance does not stop the next one.
		& $Self update-one --name $name
		if ($LASTEXITCODE -ne 0) { $failed += $name }
	}
	if ($failed.Count -gt 0) { Fail "Not updated: $($failed -join ', '). The lines above say why. Try each one again: vibeplace.cmd update <name>" }
	Say "Every instance is updated."
}

function Do-Restore($folder) {
	Need-Settings
	if (-not $folder -or -not (Test-Path (Join-Path $folder "database.sql.gz"))) { Fail "Usage: $(Get-Cmdline 'restore') $($script:BackupDir)\<folder>" }
	$dir = (Resolve-Path $folder).Path
	# A backup from the folder of another instance is most likely a slip.
	$owner = ""
	$place = "$folder" -replace "\\", "/" -replace "^\./", ""
	if ($place -match "^instances/([^/]+)/backups/") { $owner = $Matches[1] } elseif ($place -match "^backups/") { $owner = "default" }
	if ($owner -and $owner -ne $script:Instance) { Fail "That backup belongs to the instance `"$owner`", and this command works on `"$($script:Instance)`". Run: vibeplace.cmd restore --name $owner $folder   To use it here anyway, copy the folder to $($script:BackupDir) first." }
	if ($script:Instance -eq "default") {
		Write-Host "This REPLACES the current database and archive with $folder."
	} else {
		Write-Host "This REPLACES the database and archive of the instance `"$($script:Instance)`" with $folder."
	}
	if ((Read-Host "Type RESTORE to continue") -cne "RESTORE") { Fail "Nothing was changed." }
	Dc stop app
	Dc up -d db; Check "Starting the database"
	$load = 'gunzip -c /backup/database.sql.gz | MYSQL_PWD=$MARIADB_ROOT_PASSWORD mariadb -h db -uroot vibeplace'
	Dc run --rm --no-deps -T -v "${dir}:/backup" db sh -c $load; Check "The database restore"
	if (Test-Path (Join-Path $dir "archive.tar")) {
		Dc run --rm --no-deps -T -v "${dir}:/backup" --user root tools sh -c 'find /archive -mindepth 1 -delete; tar -C /archive -xf /backup/archive.tar; chown -R node:node /archive'
		Check "The archive restore"
	}
	if (Test-Path (Join-Path $dir "event-media.tar")) {
		Dc run --rm --no-deps -T -v "${dir}:/backup" --user root tools sh -c 'find /event-media -mindepth 1 -delete; tar -C /event-media -xf /backup/event-media.tar; chown -R node:node /event-media'
		Check "The event media restore"
	}
	if (Test-Path (Join-Path $dir "shares.tar")) {
		Dc run --rm --no-deps -T -v "${dir}:/backup" --user root tools sh -c 'find /shares -mindepth 1 -delete; tar -C /shares -xf /backup/shares.tar; chown -R node:node /shares'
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
	# One owner at a time: the role is given here only, never on the site.
	if ($role -eq "owner") {
		$current = "$(Run-Sql "SELECT name FROM User WHERE role='owner' AND NOT ($match) LIMIT 1;")".Trim()
		if ($current) { Fail "$current is the owner, and there is one owner at a time. First: vibeplace.cmd promote $current admin" }
	}
	Run-Sql "UPDATE User SET role='$role' WHERE $match;" | Out-Null
	Write-Host "$name is now: $role"
}

# Deletes the chosen instance and nothing else: every Docker call carries its project name.
function Do-Uninstall {
	$word = "DELETE"
	$tag = "local"
	$project = Project-Name
	$named = $script:Instance -ne "default"
	$complete = (Test-Path $script:EnvFile) -and (Test-Path $script:AppFile)
	if ($named) {
		$word = $script:Instance
		$tag = $script:Instance
		if (-not (Test-Path "instances\$($script:Instance)") -and -not (docker ps -aq --filter "label=com.docker.compose.project=$project")) {
			Fail "There is no instance named `"$($script:Instance)`". See them with vibeplace.cmd list"
		}
		Write-Host "This DELETES the instance `"$($script:Instance)`": database, archive and settings. No other instance is touched."
		Write-Host "Backups in $($script:BackupDir) stay."
	} else {
		Write-Host "This DELETES the site: database, archive and settings. Backups in the backups folder stay."
	}
	# Asked on a console only, so a script that answers the next question still works.
	if ($complete -and -not [Console]::IsInputRedirected) {
		if ((Read-Host "Make a backup first? (Y/n)") -notmatch "^(n|no)$") { Do-Backup }
	}
	if ((Read-Host "Type $word to continue") -cne $word) { Fail "Nothing was changed." }
	if (-not $named -or $complete) {
		Dc --profile http --profile https --profile tunnel --profile tools down --volumes --remove-orphans
	} else {
		# A settings file is gone, so Compose cannot read the stack: remove what carries the project label.
		$ids = @(docker ps -aq --filter "label=com.docker.compose.project=$project")
		if ($ids.Count -gt 0) { docker rm -f @ids *> $null }
		$ids = @(docker volume ls -q --filter "label=com.docker.compose.project=$project")
		if ($ids.Count -gt 0) { docker volume rm @ids *> $null }
		docker network rm "${project}_default" *> $null
	}
	docker image rm "vibeplace-app:$tag" "vibeplace-share:$tag" *> $null
	Remove-Item $script:EnvFile, $script:AppFile, $script:StampFile -ErrorAction SilentlyContinue
	if ($named) {
		$folder = "instances\$($script:Instance)"
		# A logo in the branding folder stays, like the backups.
		if ((Test-Path "$folder\branding") -and -not (Get-ChildItem "$folder\branding" -Force)) { Remove-Item "$folder\branding" }
		if ((Test-Path $folder) -and -not (Get-ChildItem $folder -Force)) { Remove-Item $folder }
		Write-Host "Removed the instance `"$($script:Instance)`"."
	} else {
		Write-Host "Removed. Delete this folder to remove the files too."
	}
}

# A numbered menu: vibeplace.cmd with no command (a double-click).
function Show-Menu {
	$who = @()
	if ($script:Instance -ne "default") { $who = @("--name", $script:Instance) }
	while ($true) {
		Write-Host ""
		Write-Host "vibeplace  " -ForegroundColor Cyan -NoNewline
		if ($who.Count -gt 0) { Write-Host "instance `"$($script:Instance)`"  " -NoNewline }
		if (Test-Path $script:AppFile) { Write-Host (Site-Url) -ForegroundColor Cyan } else { Write-Host "not installed yet: start install.cmd" }
		Write-Host ""
		Write-Host "  1. Start the site"
		Write-Host "  2. Stop the site"
		Write-Host "  3. Restart"
		Write-Host "  4. What is running"
		Write-Host "  5. Back up"
		Write-Host "  6. Update to a new version"
		Write-Host "  7. Open the site in the browser"
		Write-Host "  8. All commands"
		Write-Host "  9. List the instances"
		Write-Host "  0. Leave"
		Write-Host ""
		$choice = Read-Host "Type a number"
		# Each choice runs in its own PowerShell, so a failed one comes back to the menu.
		switch ($choice) {
			"1" { & $Self start @who }
			"2" { & $Self stop @who }
			"3" { & $Self restart @who }
			"4" { & $Self status @who }
			"5" { & $Self backup @who }
			"6" { & $Self update @who }
			"7" { if (Test-Path $script:AppFile) { Start-Process (Site-Url) } else { Warn "Not installed yet." } }
			"8" { Show-Usage }
			"9" { & $Self list }
			{ $_ -in "0", "q", "" } { return }
			default { Warn "Type a number from 0 to 9." }
		}
	}
}

function Show-Usage {
	Write-Host @"
Usage: vibeplace.cmd <command> [instance]      (no command, or a double-click: a menu)

  start | stop | restart     run or stop the site
  status                     what is running
  logs                       follow the server log (Ctrl+C to leave)
  setup                      ask the setup questions again, then: restart
  rebuild                    build again after a name or logo change, then restart
  update                     new version: backup, build, database upgrade, restart
  backup                     save database, archive, event media, share codes and settings
  restore <folder>           put a backup back
  promote <name> <role>      roles: user, moderator, global_moderator, admin, owner
  staff                      list the owner, admins and moderators
  regions                    download city names for the regional leaderboards
  run <command...>           run a command in the server image (operator scripts)
  uninstall                  delete the site and its data

Several instances on one computer (docs\instances.md):

  new <name>                 make another instance: its own rules, data and port
  new <name> --from <other>  the same, starting from the settings of another instance
  list                       name, status, port and address of every instance
  update --all               update every instance, one after the other
  remove <name>              delete one instance and its data

Every command works on one instance. Name it after the command (start creative) or
with --name (promote --name creative Ann admin). Without a name: the first install.
"@
}

$Self = Join-Path $Root "vibeplace.cmd"
$command = if ($args.Count -gt 0) { $args[0] } elseif ([Console]::IsInputRedirected) { "help" } else { "menu" }
$rest = @(); if ($args.Count -gt 1) { $rest = @($args[1..($args.Count - 1)]) }
if ($command -in @("help", "-h", "--help")) { Show-Usage; exit 0 }

# The instance: --name <name> anywhere, or the first word after the commands listed below.
# After "run" only a leading --name counts: the rest belongs to the command that is run.
$chosen = ""
if ($command -eq "run") {
	if ($rest.Count -gt 0 -and "$($rest[0])" -eq "--name") {
		if ($rest.Count -lt 2) { Fail "--name needs a name." }
		$chosen = "$($rest[1])"
		$rest = @($rest | Select-Object -Skip 2)
	} elseif ($rest.Count -gt 0 -and "$($rest[0])".StartsWith("--name=")) {
		$chosen = "$($rest[0])".Substring(7)
		$rest = @($rest | Select-Object -Skip 1)
	}
} else {
	$kept = @()
	for ($i = 0; $i -lt $rest.Count; $i++) {
		$word = "$($rest[$i])"
		if ($word -eq "--name") {
			if ($i + 1 -ge $rest.Count) { Fail "--name needs a name." }
			$chosen = "$($rest[$i + 1])"
			$i++
		} elseif ($word.StartsWith("--name=")) { $chosen = $word.Substring(7) }
		elseif ($word -eq "--all") { $script:All = $true }
		else { $kept += $word }
	}
	$rest = $kept
	$takesName = "menu", "install", "new", "setup", "settings", "start", "stop", "restart", "status", "logs", "rebuild", "update", "update-one", "backup", "staff", "regions", "uninstall", "remove"
	if ($takesName -contains $command -and -not $chosen -and $rest.Count -gt 0 -and -not "$($rest[0])".StartsWith("-")) {
		$chosen = "$($rest[0])"
		$rest = @($rest | Select-Object -Skip 1)
	}
}
if ($script:All -and ($command -ne "update" -or $chosen)) { Fail "--all works with update only, and without an instance name:  vibeplace.cmd update --all" }
if ($command -eq "remove" -and -not $chosen) { Fail "Usage: vibeplace.cmd remove <name>   See the names with vibeplace.cmd list" }
if ($chosen) { Select-Instance $chosen }

Need-Docker
switch ($command) {
	"install" { Do-Install $rest }
	"new" { Do-New $rest }
	"list" { Do-List }
	{ $_ -in "setup", "settings" } {
		if ($script:Instance -ne "default") { Need-Settings }
		Run-Wizard $rest
		Write-Host "Run: $(Get-Cmdline 'restart')   to use the new settings."
	}
	"start" { Do-Start }
	"menu" { Show-Menu }
	"stop" { Do-Stop }
	"restart" { Do-Restart }
	"status" { Dc ps }
	"logs" { Dc logs -f --tail 100 app }
	"rebuild" { Need-Settings; Need-Files; Do-Build; Update-Behind; Dc up -d; Check "Starting"; Wait-Healthy }
	"update" { Do-Update }
	# One instance of "update --all": the new version is already downloaded.
	"update-one" { Need-Files; Update-One }
	"backup" { Do-Backup }
	"restore" { Do-Restore $rest[0] }
	"promote" { Do-Promote $rest[0] $rest[1] }
	"staff" { Need-Settings; Run-Sql "SELECT CONCAT(role, '  ', name) FROM User WHERE role IN ('moderator','global_moderator','admin','owner') ORDER BY FIELD(role,'owner','admin','global_moderator','moderator'), name;" }
	"regions" { Need-Settings; Dc up -d db; Dc run --rm tools npx tsx scripts/setup.ts }
	"run" { Need-Settings; Dc run --rm tools @rest }
	{ $_ -in "uninstall", "remove" } { Do-Uninstall }
	default { Show-Usage; exit 1 }
}

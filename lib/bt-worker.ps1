[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Audio.AudioPlaybackConnection,Windows.Media.Audio,ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Enumeration.DeviceInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
})[0]

function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}

function AwaitAction($WinRtAction) {
    $netTask = $asTaskAction.Invoke($null, @($WinRtAction))
    $netTask.Wait(-1) | Out-Null
}

function Emit($obj) {
    $json = $obj | ConvertTo-Json -Compress -Depth 4
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

$script:conn = $null
$script:connectedId = $null
$script:connectedName = $null
$script:wantConnected = $false
$script:closedStrikes = 0

function Disconnect-Current {
    $script:wantConnected = $false
    $script:closedStrikes = 0
    if ($null -ne $script:conn) {
        try { $script:conn.Dispose() } catch {}
        $script:conn = $null
    }
    $script:connectedId = $null
    $script:connectedName = $null
}

function Open-BtConnection($id, $name) {
    if ($null -ne $script:conn) {
        try { $script:conn.Dispose() } catch {}
        $script:conn = $null
    }

    $conn = [Windows.Media.Audio.AudioPlaybackConnection]::TryCreateFromId($id)
    if ($null -eq $conn) {
        return @{ ok = $false; status = "Null"; error = "Не удалось создать Bluetooth-соединение. Убедитесь, что телефон сопряжён в Windows и Bluetooth включён." }
    }

    # StartAsync initializes the A2DP Sink listener before opening
    try {
        AwaitAction ($conn.StartAsync())
    } catch {
        try { $conn.Start() } catch {}
    }

    $openResult = Await ($conn.OpenAsync()) ([Windows.Media.Audio.AudioPlaybackConnectionOpenResult])
    $statusStr = $openResult.Status.ToString()

    if ($statusStr -eq "Success") {
        $script:conn = $conn
        $script:connectedId = $id
        $script:connectedName = $name
        $script:wantConnected = $true
        $script:closedStrikes = 0
        return @{ ok = $true; status = $statusStr; error = $null }
    } else {
        try { $conn.Dispose() } catch {}
        $errMsg = "Bluetooth статус: $statusStr."
        if ($statusStr -eq "DeniedBySystem") {
            $errMsg = "Windows отклонила подключение (DeniedBySystem). Проверь, что на ПК разрешён Bluetooth-приём."
        } elseif ($statusStr -eq "RequestTimedOut") {
            $errMsg = "Телефон не ответил вовремя. Открой Настройки → Bluetooth на телефоне и нажми на имя ПК, затем попробуй снова."
        } else {
            $errMsg = "Не удалось подключиться ($statusStr). Проверь, что телефон рядом, Bluetooth включён и на телефоне не подключены другие наушники."
        }
        if ($openResult.ExtendedError) {
            $errMsg = "$errMsg [$($openResult.ExtendedError.Message)]"
        }
        return @{ ok = $false; status = $statusStr; error = $errMsg }
    }
}

Emit @{ event = "ready" }

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if (-not $line) { continue }

    try {
        $req = $line | ConvertFrom-Json
        $cmd = $req.cmd

        if ($cmd -eq "list") {
            $aqs = [Windows.Media.Audio.AudioPlaybackConnection]::GetDeviceSelector()
            $devs = Await ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($aqs)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
            $list = @()
            foreach ($d in $devs) {
                $isConn = ($script:wantConnected -and $script:connectedId -eq $d.Id -and $null -ne $script:conn -and $script:conn.State.ToString() -eq "Opened")
                $list += @{
                    id = $d.Id
                    name = $d.Name
                    isConnected = $isConn
                }
            }
            Emit @{ event = "devices"; reqId = $req.reqId; devices = $list }
        }
        elseif ($cmd -eq "connect") {
            Disconnect-Current
            $id = $req.id
            $name = $req.name
            Emit @{ event = "state"; status = "connecting"; deviceId = $id; deviceName = $name; error = $null }

            $res = Open-BtConnection $id $name
            if ($res.ok) {
                Emit @{ event = "state"; status = "connected"; deviceId = $id; deviceName = $name; error = $null }
                Emit @{ event = "connectResult"; reqId = $req.reqId; ok = $true }
            } else {
                Emit @{ event = "state"; status = "disconnected"; deviceId = $null; deviceName = $null; error = $res.error }
                Emit @{ event = "connectResult"; reqId = $req.reqId; ok = $false; error = $res.error }
            }
        }
        elseif ($cmd -eq "disconnect") {
            Disconnect-Current
            Emit @{ event = "state"; status = "disconnected"; deviceId = $null; deviceName = $null; error = $null }
            Emit @{ event = "disconnectResult"; reqId = $req.reqId; ok = $true }
        }
        elseif ($cmd -eq "status") {
            if ($script:wantConnected -and $null -ne $script:conn) {
                $st = $script:conn.State.ToString()
                if ($st -eq "Opened") {
                    $script:closedStrikes = 0
                    Emit @{ event = "statusResult"; reqId = $req.reqId; status = "connected"; deviceId = $script:connectedId; deviceName = $script:connectedName }
                } else {
                    $script:closedStrikes++
                    # Don't kill on a single transient flicker — attempt gentle auto-reopen on strike 2
                    if ($script:closedStrikes -eq 2) {
                        $reopen = Await ($script:conn.OpenAsync()) ([Windows.Media.Audio.AudioPlaybackConnectionOpenResult])
                        if ($reopen.Status.ToString() -eq "Success") {
                            $script:closedStrikes = 0
                            Emit @{ event = "statusResult"; reqId = $req.reqId; status = "connected"; deviceId = $script:connectedId; deviceName = $script:connectedName }
                            continue
                        }
                    }
                    if ($script:closedStrikes -ge 3) {
                        $devName = $script:connectedName
                        Disconnect-Current
                        Emit @{ event = "state"; status = "disconnected"; deviceId = $null; deviceName = $null; error = "Телефон ($devName) разорвал Bluetooth-аудио. Совет: если наушники тоже подключены по Bluetooth к этому же адаптеру, или телефон ушёл на AirPods — выбери на телефоне вывод звука на ПК." }
                        Emit @{ event = "statusResult"; reqId = $req.reqId; status = "disconnected"; deviceId = $null; deviceName = $null }
                    } else {
                        Emit @{ event = "statusResult"; reqId = $req.reqId; status = "connected"; deviceId = $script:connectedId; deviceName = $script:connectedName }
                    }
                }
            } else {
                Emit @{ event = "statusResult"; reqId = $req.reqId; status = "disconnected"; deviceId = $null; deviceName = $null }
            }
        }
        elseif ($cmd -eq "quit") {
            Disconnect-Current
            break
        }
    }
    catch {
        Emit @{ event = "error"; reqId = $req.reqId; error = $_.Exception.Message }
    }
}

Disconnect-Current

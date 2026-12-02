# ARASAKA AUDIO // inicia a ponte com o som do Windows (AudioHelper.cs e FineMode.cs, compilados pelo próprio Windows).
param([int]$Rate = 50)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'AudioHelper.cs'), (Join-Path $PSScriptRoot 'FineMode.cs')
[ArasakaAudio.Helper]::Run($Rate)

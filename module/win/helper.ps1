# ARASAKA AUDIO // inicia a ponte com o som do Windows (AudioHelper.cs, compilado pelo próprio Windows).
param([int]$Rate = 50)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'AudioHelper.cs'))) -Language CSharp
[ArasakaAudio.Helper]::Run($Rate)

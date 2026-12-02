# Arasaka Audio

Módulo da **Arasaka Central** que segura o volume de cada app e de cada saída de som na altura combinada.
Se um app estoura (música alta, anúncio, explosão no jogo), ele baixa **só aquele app** no Mixer de Volume do Windows até a
altura combinada e, quando passa, devolve o volume de antes aos poucos, sem ficar sobe e desce.

- Regra geral para todos os apps e regra própria por app (limite, folga, reação rápida/normal/suave, "nunca mexer")
- Limite geral por saída (fone, caixas, HDMI): baixa o volume da saída inteira
- "Usar a altura de agora": calibra o limite com o som que está tocando
- Liga/desliga num clique ou pelo atalho global (padrão `Ctrl+Alt+L`), histórico do que foi ajustado, aviso discreto
- Ao desligar, fechar a Central ou cair, os volumes voltam ao que a pessoa tinha deixado (`restore.json`)
- Windows 10/11, sem administrador. Linux ainda não.

## Como funciona

| Parte | O que faz |
|---|---|
| `module/win/AudioHelper.cs` + `helper.ps1` | Ponte com o Core Audio (`IAudioSessionManager2`, `ISimpleAudioVolume`, `IAudioMeterInformation`, `IAudioEndpointVolume`), compilada pelo próprio Windows (PowerShell `Add-Type`). Manda uma foto por linha JSON a cada 50 ms e recebe comandos de volume. |
| `module/limiter.js` | O limitador: média curta dos picos, envelope que segura e solta devagar, histerese (folga), corte máximo. |
| `module/engine.js` | Aplica as regras às fotos, agrupa as sessões por programa, percebe quando a pessoa mexe no volume, gera comandos e "episódios" para o histórico. |
| `module/backend.js` | Motor do módulo na Central: helper, configuração, histórico, avisos, atalho, ferramentas para a IA. |
| `web/` | A tela (Painel, Regras, Histórico, Ajustes). |

No Windows 10/11 o medidor de cada app mostra o som **antes** do volume do app e o medidor da saída mostra a mistura
**antes** do volume da saída (conferido com `npm run probe`). Por isso o limitador mede "na altura da pessoa" e o corte não
atrapalha a medição.

## Comandos

```
npm test                 # testes do limitador e do motor (sem som de verdade)
node test/real/probe.js  # Windows: confere se o medidor vem antes ou depois do volume (toca um tom na "Saída Digital")
node test/real/e2e.js    # Windows: teste completo com som de verdade (só o app do teste tem regra)
npm run dev              # a tela no navegador, http://127.0.0.1:5178 (o kit visual vem de ../repo ou ../ArasakaCentral)
npm run module           # gera dist/piphin-module-audio-<versão>.zip
npm run release          # push + tag vX.Y.Z + Release com o zip (ou crie a tag e deixe o workflow publicar)
```

Atenção: `npm run dev` usa os seus apps de verdade. Os testes reais tocam o tom na saída escolhida (padrão "Saída Digital").

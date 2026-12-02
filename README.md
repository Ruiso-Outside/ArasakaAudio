# Arasaka Audio

Módulo da **Arasaka Central** que segura o volume de cada app e de cada saída de som na altura combinada.
Se um app estoura (música alta, anúncio, explosão no jogo), ele baixa **só aquele app** no Mixer de Volume do Windows até a
altura combinada e, quando passa, devolve o volume de antes aos poucos, sem ficar sobe e desce.

- Regra geral para todos os apps e regra própria por app (limite, folga, reação rápida/normal/suave, "nunca mexer")
- **Subir quando estiver baixo** (por regra): som abaixo da altura mínima por uns segundos sobe devagar (1,5 dB/s) até o aumento máximo; silêncio não sobe, e uma parte alta é cortada na hora. No modo normal só sobe até 100% do app; com o modo fino amplifica de verdade
- **Modo fino** por app (botão "Fino" no Painel): corta só o instante do estouro (uma explosão, um grito) e deixa o resto do som igual
- Limite geral por saída (fone, caixas, HDMI): baixa o volume da saída inteira
- "Usar a altura de agora": calibra o limite com o som que está tocando
- Liga/desliga num clique ou pelo atalho global (padrão `Ctrl+Alt+L`), histórico do que foi ajustado, aviso discreto
- Ao desligar, fechar a Central ou cair, os volumes voltam ao que a pessoa tinha deixado (`restore.json`)
- Windows 10/11, sem administrador. Linux ainda não.

## Como funciona

| Parte | O que faz |
|---|---|
| `module/win/AudioHelper.cs` + `helper.ps1` | Ponte com o Core Audio (`IAudioSessionManager2`, `ISimpleAudioVolume`, `IAudioMeterInformation`, `IAudioEndpointVolume`), compilada pelo próprio Windows (PowerShell `Add-Type`). Manda uma foto por linha JSON a cada 50 ms e recebe comandos de volume. |
| `module/win/FineMode.cs` | Modo fino: captura o som de um processo (captura por processo do Windows 10 2004+/11), passa por um limitador de pico com 3 ms de olhar à frente e toca de novo na mesma saída, numa sessão própria ("Arasaka Audio · modo fino"). |
| `module/limiter.js` | O limitador: média curta dos picos, envelope que segura e solta devagar, histerese (folga), corte máximo. |
| `module/engine.js` | Aplica as regras às fotos, agrupa as sessões por programa, percebe quando a pessoa mexe no volume, gera comandos e "episódios" para o histórico. |
| `module/backend.js` | Motor do módulo na Central: helper, configuração, histórico, avisos, atalho, ferramentas para a IA. |
| `web/` | A tela (Painel, Regras, Histórico, Ajustes). |

### Modo fino, como funciona

O Windows só deixa mudar o volume do app inteiro; o app mistura música, tiros e vozes antes. No modo fino:

1. o helper abre uma captura só daquele processo e uma saída própria, calada ("aquecendo");
2. quando a cópia está rodando, a troca é feita de uma vez: o app original vai para **0,1%** no Mixer (-60 dB, inaudível)
   e a cópia passa a ser compensada **×1000** (a captura vem *depois* do volume do app, em ponto flutuante, sem perda);
   a cópia fica calada até a captura mostrar que o original já abaixou (o som que estava a caminho ainda vem alto);
3. cada amostra passa pelo limitador de pico: o teto é a altura combinada + a folga; só o instante que passa do teto é baixado;
4. ao desligar, o volume do original volta exato e só então a cópia é desligada.

Medido neste PC: atraso de **~33 ms**, zero estalos, ~1,6% de um núcleo. Se a captura não funcionar (Windows antigo,
app protegido), o motor volta sozinho ao modo normal daquele app e mostra o aviso.

O Windows guarda o volume de cada programa. Se um app fecha com o volume ainda mexido (cortado, ou em 0,1% do modo fino),
o motor lembra o volume da pessoa (`restore.json`) e devolve quando o app abrir de novo.

### Medidores

No Windows 10/11 o medidor de cada app mostra o som **antes** do volume do app e o medidor da saída mostra a mistura
**antes** do volume da saída (conferido com `npm run probe`). Por isso o limitador mede "na altura da pessoa" e o corte não
atrapalha a medição.

## Comandos

```
npm test                 # testes do limitador e do motor (sem som de verdade)
node test/real/probe.js  # Windows: confere se o medidor vem antes ou depois do volume (toca um tom na "Saída Digital")
node test/real/e2e.js    # Windows: teste completo com som de verdade (só o app do teste tem regra)
node test/real/fine-probe.js  # Windows: captura por processo + limitador do modo fino, direto no helper
node test/real/e2e-boost.js   # Windows: subida com modo fino (tom baixo sobe até a altura mínima, trecho alto fica no teto)
node test/real/e2e-two.js     # Windows: app com sessão em duas saídas (uma cópia só, sem cortes); só mexe no processo do tom
node test/real/e2e-fine.js    # Windows: modo fino completo (explosões curtas, ligar e desligar tocando, auditoria dos comandos)
npm run dev              # a tela no navegador, http://127.0.0.1:5178 (o kit visual vem de ../repo ou ../ArasakaCentral)
npm run module           # gera dist/piphin-module-audio-<versão>.zip
npm run release          # push + tag vX.Y.Z + Release com o zip (ou crie a tag e deixe o workflow publicar)
```

Atenção: `npm run dev` usa os seus apps de verdade. Os testes reais tocam o tom na saída escolhida (padrão "Saída Digital").

## Licença

PolyForm Strict 1.0.0 (veja `LICENSE.md`), como os outros módulos da Arasaka Central.

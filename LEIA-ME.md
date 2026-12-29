# Airwave

Transmita a tela do seu computador para até 5 amigos, cada um na sua rede. Só quem cria a sala precisa deste app. Os amigos abrem um link no navegador.

## Como usar

1. Abra o `Iniciar.bat`. Aparece uma janela de texto, e o navegador abre na sua página.
2. Escolha o nome e a senha da sala e clique em **Criar sala**.
3. Clique em **Convidar** e em **Copiar link e senha**, e mande para os amigos. O link pode levar até um minuto para ficar pronto.
4. Clique em **Transmitir tela**, escolha a qualidade e depois a tela, a janela ou a aba.

Todos na sala podem transmitir, e cada um pode assistir a várias transmissões ao mesmo tempo.

Deixe o computador ligado e a janela de texto aberta enquanto usam. Se ela for fechada, a sala acaba. **O link muda cada vez que o Airwave é aberto.**

## O que cada aparelho faz

| Aparelho | Assistir | Transmitir |
| --- | --- | --- |
| Computador com Chrome ou Edge | Sim | Sim, com som |
| Celular | Sim | Não |

O app foi testado no Chrome e no Edge para Windows. O celular foi só simulado, sem usar um aparelho de verdade. Firefox e Safari, inclusive no iPhone, não foram testados.

## Som

| Você transmite | O que fazer |
| --- | --- |
| Uma aba | Nada, o som já vem ligado |
| Uma janela ou jogo | Na escolha da janela, ligue a opção de compartilhar o áudio do app |
| A tela inteira | No Airwave, escolha o som **Do computador**. Depois, na escolha da tela, ligue o áudio do sistema |

Com o som do computador, os amigos ouvem tudo o que toca nele. Se vocês estiverem conversando por outro app, eles ouvem a própria voz de volta.

## Qualidade e internet

O vídeo sai do seu computador uma vez para cada pessoa que assiste. Multiplique o valor pelo número de espectadores e compare com a sua velocidade de **upload**:

| Qualidade | 30 quadros por segundo | 60 quadros por segundo |
| --- | --- | --- |
| 720p | 3 Mbps | 4,5 Mbps |
| 1080p | 5 Mbps | 8 Mbps |
| 1440p | 8 Mbps | 12 Mbps |

Se a internet não der conta, o Airwave diminui a qualidade sozinho e avisa embaixo da tela.

Nos testes, abas chegaram a 60 quadros por segundo. Janelas ficaram perto de 40, porque o Chrome limita quanto do processador a captura pode usar.

## Problemas comuns

| O que acontece | O que fazer |
| --- | --- |
| O link não abre para um amigo | O link muda cada vez que o Airwave é aberto. Clique em **Convidar** e mande o atual |
| "O link público mudou", no alto da sala | O túnel gratuito trocou de endereço. Clique em **Convidar** e mande o novo |
| "A Cloudflare bloqueou novos por até 1 hora" | O Airwave foi aberto muitas vezes em pouco tempo. Deixe-o aberto: ele tenta de novo a cada 2 minutos |
| "Não deu para conectar" com alguém | A rede de um dos dois bloqueia conexões diretas. Veja a próxima seção |
| "Não foi possível criar o link público" | Confira se este computador está com internet. Se estiver, a rede está bloqueando a Cloudflare. Tente outra |
| "O túnel não conseguiu se conectar" | A rede ou o firewall deste computador está bloqueando o túnel. Tente outra internet ou libere a porta de saída 7844 |
| "Muitas senhas erradas" para quem não errou | Espere 5 minutos. Se ninguém do grupo errou, alguém de fora tem o link: crie outra sala e mande o convite dela |
| Transmissão sem som | Clique em **Trocar tela** e ligue a opção de áudio ao escolher. Para a tela inteira, escolha antes o som **Do computador** |
| O jogo aparece preto | Use o jogo em janela sem bordas ou transmita a tela inteira |
| A imagem congela quando você minimiza a janela | Deixe a janela aberta, mesmo que atrás de outras |
| A imagem trava | Diminua os quadros por segundo ou a resolução em **Qualidade** |
| "Falta o arquivo cloudflared.exe" | Baixe `cloudflared-windows-amd64.exe` em <https://github.com/cloudflare/cloudflared/releases> e salve como `bin\cloudflared.exe`. O Airwave o encontra sozinho em até 30 segundos |
| "O Windows não conseguiu abrir o cloudflared.exe" | Veja se o antivírus bloqueou o arquivo. Se não, baixe-o de novo, como na linha acima |

## Se alguém não conseguir conectar

O vídeo vai direto de um computador para o outro. Algumas redes bloqueiam isso, principalmente as de celular, empresas e faculdades. Primeiro, tente outra rede. Se não resolver, ligue um retransmissor, que entra em ação só para quem não consegue a conexão direta.

A Cloudflare oferece um com 1.000 GB por mês de graça e cobra US$ 0,05 por GB depois disso. Em 1080p a 30 quadros, cada pessoa que passa por ele gasta cerca de 2 GB por hora.

1. Crie uma conta em <https://dash.cloudflare.com> e, no menu **Realtime**, abra **TURN Server** e crie uma chave.
2. Faça uma cópia do `config.exemplo.json` com o nome `config.json`.
3. Cole o identificador da chave em `idChave` e o token em `token`.
4. Feche o Airwave e abra de novo.

O `config.json` guarda um segredo seu. Não mande esse arquivo para ninguém.

## Segurança

- Só quem abre o Airwave neste computador cria salas e vê as senhas. O endereço da sua página, que aparece na janela de texto, não funciona de fora.
- Para entrar, é preciso ter o link e a senha. Depois de 8 senhas erradas, o endereço de quem errou fica bloqueado por 5 minutos. Com 100 erros somados, ninguém mais entra na sala nesse tempo, a não ser você. Quem já está nela continua.
- O vídeo e o som vão criptografados, direto entre os participantes. Pelo túnel passam a página, as mensagens da sala e as miniaturas.
- Como a conexão é direta, os participantes conseguem descobrir o endereço IP uns dos outros. Convide só quem você conhece.

## Opções

Todas ficam no `config.json`, que é opcional.

| Campo | Para que serve |
| --- | --- |
| `porta` | Porta usada neste computador. Se estiver ocupada, o Airwave tenta as 9 seguintes |
| `maxEspectadores` | Quantas pessoas podem assistir a cada transmissão, de 1 a 11 |
| `turnCloudflare` | Chave do retransmissor da Cloudflare |
| `servidoresIce` | Outros retransmissores, no formato `{ "urls": "turn:exemplo.com:3478", "username": "...", "credential": "..." }` |

Para usar em outro computador, copie a pasta inteira. Ele precisa do [Node.js](https://nodejs.org) 22 ou mais novo.

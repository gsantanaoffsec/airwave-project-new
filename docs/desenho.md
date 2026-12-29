# Airwave: desenho do app

Aprovado em 28/12/2026.

## Objetivo

Transmitir a tela para amigos em redes diferentes, com os recursos de transmissão do Discord, sem instalar nada no computador de quem assiste.

## Decisões

| Tema | Decisão |
| --- | --- |
| Público | Até 5 espectadores por transmissão (ajustável em `config.json`) |
| Acesso | Link aberto no navegador; transmitir exige Chrome ou Edge no computador |
| Hospedagem | PC de quem cria a sala, com link público pelo túnel gratuito da Cloudflare |
| Vídeo | Direto entre os PCs (WebRTC), uma conexão por espectador |
| Codificação | H.264 na placa de vídeo. No Windows, com camadas de tempo (veja abaixo) |
| Proteção | Sala com senha; só o dono do PC cria salas |
| Fora desta versão | Chat de voz, chat de texto e webcam |

## Partes

| Arquivo | Responsabilidade |
| --- | --- |
| `servidor/salas.js` | Regras da sala, sem conhecer rede: entrada, senha, quem transmite, quem assiste |
| `servidor/web.js` | Páginas, API do dono e WebSocket |
| `servidor/tunel.js` | Abre, vigia e reabre o `cloudflared` |
| `servidor/link-publico.js` | Confere se o link público já chega neste app |
| `servidor/conexao-ice.js` | Endereços STUN e, se configurado, credenciais do retransmissor |
| `servidor/config.js` | Lê e confere o `config.json` |
| `servidor/janela.js` | Escreve na janela do programa sem parar o servidor |
| `servidor/iniciar.js` | Junta as partes e abre o navegador |
| `publico/js/canal.js` | WebSocket do navegador, com reconexão |
| `publico/js/transmissao.js` | Captura da tela e envio para cada espectador |
| `publico/js/recepcao.js` | Recebe as transmissões dos outros |
| `publico/js/palco.js` | Quadros de vídeo e seus controles |
| `publico/js/sala.js` | Liga canal, transmissão, recepção e interface |
| `publico/js/principal.js` | Telas de início e de entrada |

## Conversa entre navegador e servidor

O servidor manda o retrato completo da sala (`sala`) a cada mudança. Cada navegador compara o retrato com o que já tem aberto e corrige a diferença. Assim, uma mensagem perdida não deixa ninguém preso num estado errado.

| Do navegador | Efeito |
| --- | --- |
| `entrar` | Entra com nome e senha |
| `retomar` | Volta para a mesma vaga depois de uma queda ou de recarregar a página |
| `transmitir`, `parar` | Começa, altera ou encerra a própria transmissão |
| `assistir`, `deixar` | Entra ou sai da lista de espectadores de alguém |
| `sinal` | Dados de conexão entre um transmissor e um espectador dele |
| `miniatura` | Imagem pequena mostrada a quem ainda não assiste |

Quem transmite sempre faz a oferta de conexão. Cada conexão tem um número de sessão, e sinais de sessões antigas são ignorados.

## Falhas previstas

- **Queda do WebSocket:** o vídeo continua, pois não depende do servidor. A página tenta voltar por um minuto e meio, e a vaga fica guardada por 2 minutos. Assim, quem volta encontra tudo como estava. Quem está sem conexão cede o lugar se a sala ou a transmissão estiver cheia. Cede também a quem entra com o mesmo nome, que deve ser a própria pessoa voltando por outro link.
- **Página recarregada:** a aba guarda a vaga, o nome e a senha até a pessoa sair ou a sala acabar. Com isso ela volta sem digitar nada, mesmo que a vaga já tenha expirado. Se a conexão falhar nessa hora, a página continua tentando por um minuto e meio.
- **Queda da internet:** sala e vídeo caem juntos, e os sinais mandados nessa hora se perdem. Na volta, cada lado recomeça do zero os vídeos que não estão ao vivo.
- **Aparelho que dormiu:** celulares Android e Macs não contam o tempo dormido e acordam achando que o vídeo continua ligado. Por isso quem transmite também confere: se pediu outro caminho a alguém e ficou sem resposta, abre uma conexão nova a cada retrato da sala. Um deles chega sempre que alguém volta.
- **Conexão direta bloqueada:** depois de 20 segundos, o espectador vê o motivo e pode tentar de novo. O retransmissor opcional resolve esse caso.
- **Túnel caído:** o servidor abre outro, com endereço novo, e o alto da sala avisa o dono para mandar o link de novo. Quem já assistia continua por um minuto e meio e depois precisa entrar pelo link novo.
- **Rede que bloqueia o túnel:** o `cloudflared` tenta para sempre, sem encerrar. Se só o UDP estiver bloqueado, ele sugere o HTTP/2, e o servidor reabre o túnel por TCP. Se nada passar em 90 segundos, o dono é avisado para trocar de rede.
- **Limite da Cloudflare:** criar muitos links em pouco tempo bloqueia novos por 1 hora (erro 429). O servidor avisa o dono e tenta de novo a cada 2 minutos.
- **Outra configuração do `cloudflared`:** quem já o usa pode ter regras guardadas que desviariam o link. Por isso ele é aberto com uma configuração vazia.
- **Texto selecionado na janela do app:** no console antigo do Windows, a seleção segura quem escreve nela. As linhas esperam numa fila, e o servidor continua atendendo.
- **Fim do app:** o aviso de encerramento tem 1 segundo para atravessar o túnel antes de ele fechar. O `cloudflared` roda fora da janela do app, porque o Windows, ao fechá-la, encerraria o túnel primeiro e só avisaria o app 5 segundos depois. A tela final não tem botão para voltar, porque o link acaba junto com a sala.

## Proteção contra abuso

O link é público, então qualquer pessoa pode mandar mensagens ao servidor, mesmo sem a senha.

| Regra | Valor |
| --- | --- |
| Senhas erradas | 8 em 5 minutos bloqueiam aquele endereço; 100 bloqueiam a entrada na sala para todos, menos o dono |
| Conexões que ainda não entraram em uma sala | 8 por endereço, por no máximo 10 segundos |
| Mensagens de quem está na sala | 400 de uma vez, depois 100 por segundo |
| Mudanças contadas a todos (transmitir, assistir, miniatura) | 30 de uma vez, depois 2 por segundo |
| Voltas à mesma vaga | 10 de uma vez, depois 1 a cada 5 segundos |
| Mensagens à espera de quem parou de ler | 4 MB, e então a conexão é cortada |
| Conexão trocada por outra que não responde ao fechamento | Cortada em 5 segundos |
| Chave do dono | Só vale para pedidos feitos neste computador, fora do túnel |

Em IPv6, os endereços com os mesmos 64 bits iniciais contam como um só, porque cada casa recebe um bloco inteiro.

## Quando o link novo está pronto

O `cloudflared` avisa que o túnel abriu antes de o link funcionar para todos. Dois atrasos foram medidos:

- O nome leva até 20 segundos para existir no DNS. Quem pergunta antes recebe "não existe", e o Windows, o roteador e os servidores públicos guardam essa resposta por até 60 segundos.
- Depois disso, os servidores da Cloudflare podem alternar entre a página e o erro 530 por cerca de 30 segundos.

Por isso `link-publico.js` pergunta direto aos servidores oficiais do domínio, que não guardam a resposta. O link só aparece como pronto depois de três conferências seguidas, cada uma com quatro conexões novas. Se isso não acontecer em 90 segundos, o app mostra o link com um aviso.

## Codificador de vídeo no Windows

O Chrome e o Edge 159 usam por padrão o codificador D3D12, que perde quadros ao capturar abas ou com três ou mais espectadores. Medido em 1080p a 30 quadros, numa GTX 1080 Ti:

| Pedido | Codificador | Chrome, 2 espectadores | Edge, 1 espectador |
| --- | --- | --- | --- |
| Comum (L1T1) | D3D12 | 2 a 4 quadros por segundo | 10 |
| Com camadas de tempo (L1T3) | Media Foundation | 30 | 30 |

Por isso `transmissao.js` pede L1T3 no Windows. Se a placa de vídeo não aceitar camadas, ele volta ao pedido comum até o fim da transmissão. Como a tabela mostra o preço de uma decisão errada, ela segue duas regras:

- Só contam as conexões em H.264 com mais de 360 linhas. O resto o Chrome pode codificar no processador, mesmo com a placa livre.
- São precisas duas leituras seguidas. Uma isolada pode cair no meio de uma troca de codificador, que acontece quando a imagem muda de tamanho.

Vale medir de novo quando o Chrome corrigir o D3D12.

As camadas de tempo têm um efeito colateral. Uma extensão do WebRTC, a *dependency descriptor*, conta a quem assiste quais quadros são dispensáveis, e o Chrome descarta esses quadros assim que se atrasa alguns milissegundos. Medido com três espectadores em 1080p a 30 quadros, numa rede simulada com atraso de 20 a 50 ms e 0,5% de perda:

| Extensão | Quadros por segundo na tela de cada espectador |
| --- | --- |
| Negociada (padrão do Chrome) | 7 |
| Retirada por `exigirTodosOsQuadros` | 30 |

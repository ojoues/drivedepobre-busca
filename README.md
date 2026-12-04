# Biblioteca Drive de Pobre — Busca

Aplicação web estática para pesquisar livros do acervo do [Drive de Pobre](https://drivedepobre.com/livros).  
Permite buscar por **título**, **autor**, **gênero/categoria** e **sinopse** em um único campo, com filtros e paginação.

> Este projeto **não hospeda arquivos** de livros. Ele apenas indexa metadados públicos e direciona o usuário para a página original no site do Drive de Pobre.

## Demo (GitHub Pages)

Após ativar o GitHub Pages neste repositório, o site ficará disponível em:

**https://ojoues.github.io/drivedepobre-busca/**

> Se você ainda não ativou o GitHub Pages, veja a seção [Publicar no GitHub Pages](#publicar-no-github-pages).

## Funcionalidades

- **Busca unificada** por título, autor, gênero/categoria e sinopse.
- **Filtro por gênero/categoria** (barra lateral).
  - **Desktop:** painel de filtros sempre aberto (não colapsável).
  - **Mobile:** painel colapsado por padrão (pode abrir/fechar).
- **Ordenação** por relevância, título (A–Z), autor (A–Z) ou mais páginas.
- **Paginação** (10 livros por página, para carregamento mais leve).
- **Listagem inicial aleatória**: ao abrir/recarregar a página, os livros iniciais aparecem em ordem diferente.
- **Detalhes do livro** (modal com sinopse e informações).
- **Link direto** para a página original do livro no Drive de Pobre.
- **Botão “Atualizar”** para recarregar os dados do acervo.

## Como funciona

O projeto é 100% estático (HTML + CSS + JS), sem backend obrigatório.

- `index.html`: estrutura da página.
- `style.css`: estilos e responsividade.
- `app.js`: lógica de busca, filtros, paginação, modal e carregamento dos dados.
- `data/meta.json`: metadados do índice (totais, data de geração, etc.).
- `data/books.json`: acervo indexado (formato compacto com `fields` + `books`).

No carregamento, o app baixa `data/meta.json` e `data/books.json`, monta o índice em memória e faz a busca localmente no navegador.

## Botão “Atualizar”

O botão **Atualizar** (topo da página) tenta:

1. Buscar dados atualizados diretamente no `drivedepobre.com` (endpoints JSON compatíveis, quando disponíveis).
2. Se não for possível (por exemplo, CORS/endpoint indisponível), fazer fallback recarregando os arquivos locais `data/meta.json` e `data/books.json` com *cache-busting* (para pegar a versão mais recente publicada).

**Importante:** como o site de origem pode não expor um endpoint JSON público acessível pelo navegador, a atualização “real” do acervo normalmente depende de **regenerar/publicar** os arquivos em `data/`.

## Estrutura do projeto

```text
.
├── index.html      # Página principal
├── style.css       # Estilos
├── app.js          # Lógica da aplicação
├── .nojekyll       # Evita processamento do Jekyll no GitHub Pages
└── data/
    ├── meta.json   # Metadados do índice
    └── books.json  # Dados dos livros (índice)
```

## Rodar localmente

Como é um site estático, você pode servir a pasta com qualquer servidor HTTP simples.

### Opção 1 — Python

```bash
python3 -m http.server 8000
```

Abra: http://localhost:8000

### Opção 2 — Node (npx)

```bash
npx serve .
```

> Dica: abrir o `index.html` diretamente (file://) pode funcionar em alguns navegadores, mas o recomendado é usar um servidor local.

## Publicar no GitHub Pages

Este projeto já está pronto para GitHub Pages (site estático + `.nojekyll`).

### Configuração (repositório do projeto)

1. No GitHub, abra o repositório.
2. Vá em **Settings** (Configurações) → **Pages**.
3. Em **Build and deployment** / **Source**, selecione **Deploy from a branch**.
4. Em **Branch**, selecione `main` e a pasta **/ (root)**.
5. Salve.

Depois da publicação, o site ficará em:

`https://ojoues.github.io/drivedepobre-busca/`

## Atualizar o acervo (dados)

Os dados exibidos vêm de `data/books.json` e `data/meta.json`.

Para atualizar o acervo com novos livros do Drive de Pobre, é necessário regenerar esses arquivos com um processo de coleta/indexação (crawler/exportador) e publicar a nova versão no repositório.

> Observação: este repositório (nesta versão) contém a aplicação de busca e os dados já gerados. O processo de geração do índice pode variar conforme o coletor utilizado.

## Tecnologias

- HTML5
- CSS3 (responsivo, dark mode via `prefers-color-scheme`)
- JavaScript (vanilla)

## Aviso

- Projeto independente, sem afiliação oficial com o Drive de Pobre.
- Os metadados são usados para fins de busca/navegação e os links apontam para o site original.

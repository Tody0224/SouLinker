# SouLinker Desktop (Windows & Linux)

Aplicativo nativo para PC baseado em **Electron** para rodar o **SouLinker** 100% offline com pasta real de saves (`.sav` / `.dsv`), tela cheia (`F11`) e suporte plug-and-play a controles físicos (Xbox, PlayStation, Switch Pro, Steam Deck).

## Como compilar localmente

Na raiz do repositório:

```bash
# 1. Preparar o bundle limpo do emulador para o Electron
npm run build:desktop

# 2. Instalar dependências do Electron
cd apps/desktop
npm install

# 3. Rodar em modo desenvolvimento
npm start
```

### Gerar instaladores para Windows (`.exe`)
```bash
cd apps/desktop
npm run build:win
```
Artefatos gerados em `apps/desktop/dist/`:
- `SouLinker-3.0.0-win-x64-nsis.exe` (Instalador clássico com atalho no Menu Iniciar e Área de Trabalho)
- `SouLinker-3.0.0-win-x64-portable.exe` (Versão portátil, sem instalação)

### Gerar pacotes para Linux — Debian, Ubuntu e demais distros (`.deb` e `.AppImage`)
```bash
cd apps/desktop
npm run build:linux
```
Artefatos gerados em `apps/desktop/dist/`:
- `SouLinker-3.0.0-linux-x64.deb` (Pacote oficial para **Debian** e **Ubuntu**)
- `SouLinker-3.0.0-linux-x64.AppImage` (Executável universal para qualquer Linux)

## Como instalar e rodar no Debian / Ubuntu

### Opção 1: Pacote `.deb` (Recomendado para Debian e Ubuntu)
```bash
sudo apt update
sudo apt install ./SouLinker-3.0.0-linux-x64.deb
soulinker-desktop
```
*(Ou abra pelo menu de aplicativos procurando por **SouLinker**.)*

### Opção 2: Executável `.AppImage` (Sem instalar)
```bash
chmod +x SouLinker-3.0.0-linux-x64.AppImage
./SouLinker-3.0.0-linux-x64.AppImage
```
> **Dica no Ubuntu 22.04 / 24.04 e Debian 12:** caso o `.AppImage` peça `libfuse2`, instale com `sudo apt install libfuse2t64` (Ubuntu 24.04+) ou `sudo apt install libfuse2` (Debian 12 / Ubuntu 22.04).

# SouLinker Android — Guia de Publicação na Google Play Store

Este diretório contém o aplicativo Android independente (`app.soulinker.mobile`), separado do site PC e livre de qualquer arquivo protegido por direitos autorais.

## 1. Gerar o Bundle Web do App Mobile

Na raiz do repositório:

```bash
npm run build:mobile
```

Esse comando empacota somente a interface mobile (`public/mobile/`), os núcleos WebAssembly em código aberto, fontes self-hosted e páginas legais em `apps/android/www/`, executando automaticamente uma auditoria contra termos protegidos.

## 2. Sincronizar com o Projeto Capacitor / Android

Dentro de `apps/android/`:

```bash
npm install
npx cap add android
npm run cap:sync
```

> Caso o comando `npx cap add android` gere um `MainActivity.java` padrão, mantenha a implementação em `android/app/src/main/java/app/soulinker/mobile/MainActivity.java`, que injeta os cabeçalhos `COOP/COEP` necessários para o `SharedArrayBuffer` dos núcleos WASM.

## 3. Gerar o `.aab` Assinado para a Google Play

1. Abra o projeto no Android Studio (`npm run open:android`).
2. Configure sua chave de assinatura em **Build → Generate Signed Bundle / APK → Android App Bundle (.aab)**.
3. Para compilar por linha de comando após configurar o `signingConfigs` no `build.gradle`:

```bash
npm run build:aab
```

## 4. Checklist da Google Play Console

- **Política de Privacidade**: publique o site e informe a URL `https://seu-dominio/privacy.html`.
- **Segurança de Dados (Data Safety)**: marque que ROMs, patches e saves permanecem 100% locais no dispositivo e que dados de sala multiplayer são efêmeros e opcionais.
- **Descrição e Capturas de Tela**: use apenas capturas de jogos homebrew / domínio público ou da interface limpa do SouLinker, nunca de títulos comerciais de terceiros.
- **Servidor Co-op**: os usuários podem configurar a URL do servidor multiplayer em **Ajustes → Servidor Multiplayer** ou jogar 100% offline no modo Solo.

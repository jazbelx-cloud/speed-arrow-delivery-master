# SPEED ARROW · DELIVERY MASTER 0.2.1 — PWA + Android APK

## Qué contiene
- Aplicación web instalable (PWA), con manifest, iconos PNG y Service Worker con caché de archivos estáticos.
- Proyecto Android nativo WebView que empaqueta la misma aplicación dentro del APK para usarla como app independiente.
- Workflow de GitHub Actions para compilar `app-debug.apk` y entregarlo como artefacto.

## Importante: estado de entrega
Este paquete contiene el código fuente completo para ambos formatos. El APK **todavía no está compilado ni firmado para distribución**, porque este entorno no tiene Android SDK/Gradle instalado. El workflow incluido lo compila en GitHub Actions. No se ha publicado la PWA en un dominio HTTPS.

## Instalar la PWA
1. Publica el contenido de la carpeta `DELIVERY_MASTER_0_2` en un hosting HTTPS (por ejemplo, Vercel o Cloudflare Pages).
2. Abre la URL HTTPS desde Chrome en Android.
3. Menú ⋮ → **Instalar aplicación** o **Añadir a pantalla principal**.
4. La PWA guarda en caché la interfaz y módulos estáticos; las funciones Supabase requieren Internet.

## Obtener el APK con GitHub Actions
1. Sube el contenido de este proyecto al repositorio GitHub.
2. Conserva `.github/workflows/build-android-apk.yml` en la raíz.
3. Abre GitHub → Actions → **Build SPEED ARROW Android APK** → Run workflow.
4. Cuando termine, descarga el artefacto `SPEED-ARROW-DELIVERY-MASTER-APK`.
5. Extrae `app-debug.apk` e instálalo en Android autorizando la instalación desde esa fuente.

El APK de debug es para pruebas internas. Para distribuirlo públicamente se debe generar una versión release firmada con una clave privada guardada fuera del repositorio.

## Configuración Supabase
La URL predeterminada ya apunta a `https://vznwhugakgeqxruhjldn.supabase.co`. La clave anon/public o publishable debe configurarse en Datos y respaldo. Nunca colocar `service_role` ni claves secretas en el cliente.

## Pruebas y límites
- Las pruebas automatizadas cubren contratos y lógica local; no sustituyen una prueba E2E en Android real.
- La app sigue usando almacenamiento local para buena parte de la operación. No considerar sincronizados los datos locales.
- El APK incluye assets web locales. La PWA instalada requiere hosting HTTPS para service worker.
- Las notificaciones push remotas requieren completar y desplegar el backend push y configurar claves VAPID; el centro local no equivale a push del sistema.

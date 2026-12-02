# agent.md

Guía para quien trabaje en Minigit (personas o agentes): cómo se comprueba que el backend funciona y qué pruebas de ataque hay. El funcionamiento general está en [README.md](README.md).

## Reglas del proyecto

- **Arquitectura hexagonal estricta.** Las dependencias solo apuntan hacia dentro (infraestructura → puertos → dominio). Lo vigila [test/architecture.test.ts](test/architecture.test.ts): no lo relajes para que pase un cambio; cambia el diseño.
- **Las plataformas son conectores independientes.** Ningún archivo fuera de [src/infrastructure/out/connectors/](src/infrastructure/out/connectors/) puede nombrar una plataforma concreta (GitHub, GitLab, Forgejo...). También lo vigila el test de arquitectura.
- **Nunca se fuerza nada** en una plataforma ni se reescribe historia. La referencia común solo avanza cuando todas las plataformas confirman.
- **Las credenciales** vienen solo de las variables de entorno de cada conector. Git no puede usar gestores de credenciales del sistema.
- TypeScript se ejecuta directamente con Node 24 (sin compilar). Solo sintaxis que Node pueda quitar: nada de `enum`, `namespace` ni propiedades en parámetros del constructor.
- Código, comentarios y mensajes en español.

## Antes de dar un cambio por bueno

```bash
npm run check     # tipos + todos los tests (unos 15 s)
npm run ataques   # todos los scripts de ataque (unos 5 min); lee la salida
npm run ui        # la interfaz en Chrome o Edge sin ventana: capturas en claro, oscuro y móvil; falla con cualquier error de JavaScript o petición fallida
```

El runner de ataques falla si un script termina con error o imprime una línea `FALLO`. Los scripts nuevos deben comprobar sus invariantes y terminar con `OK` o `FALLO` (como 22 a 25). La CI ejecuta los tests en Linux y Windows, la prueba de humo, y cada semana los ataques 22 a 25 y las pruebas contra plataformas reales (si el repositorio tiene los secretos `MINIGIT_REAL_*`).

Si tocas autenticación, git, el hook, la persistencia o el arranque, ejecuta como mínimo los ataques de esa zona (ver la tabla) y compara con el resultado esperado. Si un arreglo nace de un ataque nuevo, añade su script aquí y un test en `test/`.

## Tests (`npm test`)

231 tests con `node:test`. Las pruebas de integración usan git real y repositorios bare locales que hacen de plataformas, con conectores de prueba ([test/support/local-connector.ts](test/support/local-connector.ts)) que aceptan rutas locales. Los de producción no las aceptan.

| Archivo | Qué cubre |
| --- | --- |
| [test/architecture.test.ts](test/architecture.test.ts) | Dependencias entre capas, adaptadores independientes, ninguna plataforma concreta fuera de los conectores |
| [test/domain/values.test.ts](test/domain/values.test.ts) | Nombres de espejo (minúsculas, reservados de Windows, 64 caracteres), ramas (reglas de git y caracteres invisibles), commits, remotos, identidad de repositorio, texto plano |
| [test/domain/sync-record.test.ts](test/domain/sync-record.test.ts) | Estados sincronizado, pendiente y divergencia, reintentos parciales, historial, inmutabilidad |
| [test/application/use-cases.test.ts](test/application/use-cases.test.ts) | Todos los casos de uso con dobles en memoria ([test/support/fakes.ts](test/support/fakes.ts)): alta, push, avisos desordenados, reintento, etiquetas, sincronización, primera migración (también fallida y bloqueada), recuperación al arrancar |
| [test/infrastructure/end-to-end.test.ts](test/infrastructure/end-to-end.test.ts) | Servidor real y git real: push a tres plataformas, plataforma caída y reintento, divergencia, push forzados y borrados rechazados, etiquetas, seguridad HTTP, sesión, primera migración |
| [test/infrastructure/http-security.test.ts](test/infrastructure/http-security.test.ts) | Revocación de sesión, bloqueo por fuerza bruta, el hook no se bloquea por errores de la web |
| [test/infrastructure/auth.test.ts](test/infrastructure/auth.test.ts) | Tokens, cookies firmadas, revocación, dirección real del cliente tras un proxy, límite de intentos |
| [test/infrastructure/connectors.test.ts](test/infrastructure/connectors.test.ts) | Qué remotos acepta cada conector y a qué host se envía el token; varias cuentas por plataforma (identificadores, nombres, cada token solo a su host, nombres de cuenta no válidos ignorados) |
| [test/infrastructure/git-remote.test.ts](test/infrastructure/git-remote.test.ts) | Protocolos permitidos, gestores de credenciales anulados, variables de git heredadas ignoradas, `--force-with-lease` solo con el commit esperado |
| [test/infrastructure/hook.test.ts](test/infrastructure/hook.test.ts) | Hook con rutas con comillas, `$` y acentos; repositorio ocupado; ramas sueltas y empaquetadas; `GIT_DIR` heredado; reset |
| [test/infrastructure/config.test.ts](test/infrastructure/config.test.ts) | Valores por defecto, valores imposibles, hosts admitidos |
| [test/infrastructure/git-http.test.ts](test/infrastructure/git-http.test.ts) | Push y clone por HTTP: credenciales, réplica, solo el protocolo de git, tamaño máximo, repositorio ocupado |
| [test/infrastructure/backup.test.ts](test/infrastructure/backup.test.ts) | Copia y restauración de ida y vuelta (estado, secretos, etiquetas, archivos de Git LFS, repositorios vacíos) y un push replicado después; no pisa datos ni actúa con Minigit en marcha |
| [test/application/automation.test.ts](test/application/automation.test.ts) | Alta automática por API con dobles: reutiliza lo existente, un fallo no registra nada, validaciones, sin dirección pública |
| [test/infrastructure/platform-apis.test.ts](test/infrastructure/platform-apis.test.ts) | Clientes de las API de GitHub, GitLab y Forgejo contra servidores que las imitan: rutas, cabeceras, cuerpos, "ya existe", actualizar sin perder el secreto, subgrupos, token oculto, sin redirecciones; cuenta y listados por páginas (Link y x-next-page), límite, una página siguiente de otro sitio no se sigue; ajustes de un repositorio (orden de desarchivar y archivar, renombrar, visibilidad en GitLab); colaboradores (invitación 201 o acceso 204 en GitHub, niveles de GitLab y baja por id, permisos de Forgejo); issues y pull requests (sin pull requests entre las issues de GitHub, state_event e iid de GitLab, merge requests cerradas sin las abiertas, type=issues de Forgejo); borrar (DELETE de cada una, 404 como ya borrado, qué permiso falta en un 403, GitLab no lista lo ya mandado borrar) |
| [test/infrastructure/automation-e2e.test.ts](test/infrastructure/automation-e2e.test.ts) | Alta automática de punta a punta con los conectores de producción y API imitadas |
| [test/application/manage.test.ts](test/application/manage.test.ts) | Editar plataformas (añadir, quitar, cambiar), renombrar y borrar con dobles; reintento tras quitar una plataforma |
| [test/infrastructure/manage-e2e.test.ts](test/infrastructure/manage-e2e.test.ts) | Lo mismo con git real: la plataforma nueva recibe las ramas, push tras renombrar, borrar deja las plataformas intactas |
| [test/application/reconcile.test.ts](test/application/reconcile.test.ts) | Puesta al día con dobles: reintentos con espera creciente, divergencias sin reintento, ramas sin replicar, consulta de plataformas (avance, rama nueva, otra historia, nombres engañosos, plataforma caída), un espejo no frena a otro; una vuelta pedida a mano durante otra espera a esa; planificador sin solapes, consulta cada `pollEveryMs`, parada ordenada |
| [test/infrastructure/reconcile-e2e.test.ts](test/infrastructure/reconcile-e2e.test.ts) | Lo mismo con git real y sin servidor: replica lo que llegó sin aviso, trae cambios y ramas nuevas de una plataforma sin webhook, otra vuelta no hace nada, un remoto caído se informa |
| [test/application/resolve.test.ts](test/application/resolve.test.ts) | Resolver divergencias con dobles: vista previa sin cambios, pérdidas de cada opción, quedarse con Minigit o con una plataforma, confirmación vieja, push en el último momento, lease rechazado, plataforma sin la rama, reintento con lo confirmado (y sin pisar lo nuevo) |
| [test/infrastructure/resolve-e2e.test.ts](test/infrastructure/resolve-e2e.test.ts) | Lo mismo con git real y la API: mensajes de los commits que se pierden, 409 con confirmación vieja, las dos opciones, push normales después |
| [test/application/delete-ref.test.ts](test/application/delete-ref.test.ts) | Borrar ramas y etiquetas con dobles: vista previa sin cambios, borrado en todas partes y del estado, rama por defecto protegida, confirmación vieja, plataforma que falla (Minigit la conserva y se repite), push en el último momento, ref solo en una plataforma, nombres no válidos |
| [test/infrastructure/delete-ref-e2e.test.ts](test/infrastructure/delete-ref-e2e.test.ts) | Lo mismo con git real y la API: rama y etiqueta anotada, limpieza de `refs/minigit/incoming`, el push de un borrado sigue rechazado, 409 si una plataforma cambió |
| [test/infrastructure/lfs-e2e.test.ts](test/infrastructure/lfs-e2e.test.ts) | Git LFS con git-lfs real (se salta si no está): push y clon por HTTP, réplica en las plataformas, archivos traídos de una plataforma y en la primera migración, credenciales del conector por cabecera, sin git-lfs no se replica a medias; servidor LFS: token, API batch, hash falso, tamaño máximo, objetos no válidos |
| [test/real/plataformas-reales.test.ts](test/real/plataformas-reales.test.ts) | Opcional (`npm run test:real`): contra GitHub, GitLab o Forgejo de verdad con `MINIGIT_REAL_<CONECTOR>_REPO`. Token, rama nueva, divergencia detectada como `rejected`, lease, fetch, etiquetas, Git LFS, API (repositorio existente, webhook creado, actualizado y quitado), borrado con lease, token oculto. Sin variables se salta |
| [test/infrastructure/observability.test.ts](test/infrastructure/observability.test.ts) | Registro en JSON y texto, nivel mínimo, secretos ocultos, sin saltos de línea ni escapes de un dato externo, trazas de error; salud del disco; cada petición registrada sin la consulta ni el token; `/healthz` 503 sin disco |
| [test/infrastructure/sqlite.test.ts](test/infrastructure/sqlite.test.ts) | El mismo contrato para los almacenes JSON y SQLite (orden, lectura, borrado, 100 guardados a la vez); SQLite: datos al reabrir, fila dañada, esquema más nuevo; paso desde JSON: de una vez, `.migrado` intactos, sin repetir, parada a medias, JSON dañado sin tocar nada; registro de actividad (orden, filtros, límite de entradas) y paso del esquema 1 al 2 |
| [test/infrastructure/web.test.ts](test/infrastructure/web.test.ts) | Interfaz servida: tipos, sin caché, CSP; todos los módulos importados existen y no sobra ninguno; nada fuera de la interfaz (rutas raras, .ts, mayúsculas); `/api/info` solo con sesión; `/api/settings` sin ningún secreto y `/api/reconcile` que deja la vuelta a la vista; ninguna plataforma nombrada en la interfaz |
| [test/application/explore.test.ts](test/application/explore.test.ts) | Explorador con dobles: rama por defecto, README, páginas y ruta, rutas que salen del repositorio o con caracteres raros y ramas con forma de opción rechazadas sin llegar a git, lo que no existe |
| [test/infrastructure/explore-e2e.test.ts](test/infrastructure/explore-e2e.test.ts) | Explorador con git real y la API: etiquetas anotadas, historia por rama, ruta y página, commits con renombrados, binarios, el primero y fusiones, carpetas con README (también LEEME), texto, binario, grande y Git LFS, descarga como adjunto, errores 400/404 |
| [test/infrastructure/markdown.test.ts](test/infrastructure/markdown.test.ts) | Markdown de los README: formato, ningún HTML ni enlace peligroso (javascript:, data:, atributos), enlaces relativos |
| [test/application/accounts.test.ts](test/application/accounts.test.ts) | Cuentas con dobles: cuenta de cada conector y token que falla, repositorios con el espejo que los usa (sin los que el conector no acepta), sin token o conector desconocido, convertir en espejo (no crea el existente, migra desde él) y sus rechazos |
| [test/application/repository-settings.test.ts](test/application/repository-settings.test.ts) | Ajustes en todas las plataformas con dobles: lectura con errores por plataforma, cambio en todas, una que falla no frena las demás, renombrar actualiza las direcciones del espejo, rama por defecto (existe en Minigit y se cambia también allí), nombres no válidos |
| [test/application/collaborators.test.ts](test/application/collaborators.test.ts) | Personas con dobles: invitar en todas con el usuario de cada una (invitación o acceso directo), una plataforma que falla, quitar y cancelar, usuarios, permisos y plataformas no válidos |
| [test/application/issues.test.ts](test/application/issues.test.ts) | Issues y pull requests con dobles: crear (título limpio), listar por plataforma, cerrar y reabrir, fusionadas entre las cerradas, solo direcciones https, una plataforma que falla, entradas no válidas |
| [test/application/activity.test.ts](test/application/activity.test.ts) | Actividad con dobles: lo que se hace se apunta con su resultado, lo que falla no, el registro junto al historial de réplicas e incidencias por fecha, filtros por tipo y espejo, páginas, entradas no válidas |
| [test/application/local-projects.test.ts](test/application/local-projects.test.ts) | Este equipo con dobles: búsqueda en segundo plano en las raíces configuradas, a qué apunta cada remoto (espejo por ruta local con otras barras o por HTTPS, plataforma, desconocido), sin Minigit en local no existe; clonar (carpeta por defecto, ya existe, nombres no válidos), sugerencia del espejo y conectar como origin o con un remoto minigit, solo proyectos encontrados; estado, ignorar, traer, subir (con mensaje si hay cambios) y descartar |
| [test/application/local-identity.test.ts](test/application/local-identity.test.ts) | Tu firma con dobles: la da y la cambia con datos válidos (sin saltos de línea, comillas ni correo sin arroba); sin Minigit en local no existe |
| [test/infrastructure/local-identity.test.ts](test/infrastructure/local-identity.test.ts) | Con git real en una configuración temporal: lee y cambia la identidad global sin tocar el resto; sin configuración, campos vacíos |
| [test/infrastructure/local-workspace.test.ts](test/infrastructure/local-workspace.test.ts) | Búsqueda en carpetas reales: sin entrar en un repositorio ya encontrado, node_modules, ocultas ni más hondo de lo pedido; remotos, rama e identidad; fuera de local, las rutas dan 404; clonar y conectar con git real y un push desde el clon que llega a las plataformas |
| [test/infrastructure/project-status.test.ts](test/infrastructure/project-status.test.ts) | Estado y acciones con git real: cambios, nuevos y renombrados, por delante y por detrás, ignorar un archivo con caracteres especiales, descartar solo lo que tiene cambios (también un renombrado), traer con rebase, subir aunque alguien haya subido antes, un choque que lo deja todo como estaba |
| [test/infrastructure/share.test.ts](test/infrastructure/share.test.ts) | Compartir: la página web de un repositorio a partir de su dirección git (https sin .git ni usuario, git@host:ruta, ssh:// sin su puerto); una ruta local o algo raro no tiene página |
| [test/infrastructure/vault.test.ts](test/infrastructure/vault.test.ts) | Credenciales cifradas: nada en claro en el disco, almacén preferido que falla y se usa el siguiente, archivo manipulado, sin clave o de otro almacén con error claro y sin quedarse bloqueado; en Windows, DPAPI de verdad |
| [test/infrastructure/connector-setup.test.ts](test/infrastructure/connector-setup.test.ts) | Cuentas guardadas con los conectores reales: se aplican al momento (y el registro oculta el token nuevo), cuentas extra, lo que no deja crear conectores no se guarda, vaciar y quitar, lo guardado manda sobre el entorno, arranca aunque no se pueda leer, cambios a la vez sin pisarse |
| [test/application/account-setup.test.ts](test/application/account-setup.test.ts) | Cuentas desde la interfaz con dobles: guardar y comprobar con la plataforma sin devolver el token, cambiar un campo sin perder el token, token rechazado se guarda y se dice, datos no válidos, no quitar una cuenta que usan los espejos, en un servidor no existe |
| [test/infrastructure/desktop.test.ts](test/infrastructure/desktop.test.ts) | Lo que la app de escritorio necesita del sistema: carpeta de datos, puerto libre, instancia en marcha, el navegador solo abre direcciones locales, lanzador sin ventana, arranque al iniciar sesión en macOS y Linux con la orden escapada, .ico, registro con tamaño máximo, código de entrada de un solo uso, avisos sin repetirse; en Windows de verdad: registro (llave de pruebas), icono y acceso directo, icono de la bandeja que lee los avisos |
| [test/infrastructure/desktop-http.test.ts](test/infrastructure/desktop-http.test.ts) | HTTP de la app: entrar con un código (una vez), arranque automático, abrir y salir solo con sesión; en un servidor no existen |
| [test/infrastructure/desktop-e2e.test.ts](test/infrastructure/desktop-e2e.test.ts) | La app de verdad en segundo plano: arranca en local y sin webhooks, una segunda apertura no arranca otra, guarda una cuenta cifrada (ni en el disco ni en el registro en claro), sale liberando la carpeta y al reabrirla conserva la cuenta |
| [test/infrastructure/desktop-attacks.test.ts](test/infrastructure/desktop-attacks.test.ts) | Intentos de romper la app de verdad: un desktop.json viejo que apunta a otro servicio que contesta, cierre brusco sin limpiar, dos aperturas a la vez, credenciales dañadas (arranca, lo dice, no deja guardar encima, empezar de nuevo), carpeta de datos inservible (sale con error sin colgarse), abrirla otra vez sin --background |
| [test/application/adopt-batch.test.ts](test/application/adopt-batch.test.ts) | Convertir varios: en segundo plano y en orden, visibilidad y descripción de cada uno, saltar los que ya son espejo, nombres libres (propietario delante, nombres raros), completar los espejos a medias, un fallo no para los demás, avisos si algo no se replicó, una a la vez, cancelar, peticiones sin sentido; con la conversión real, un repositorio vacío y la actividad |
| [test/application/delete-everywhere.test.ts](test/application/delete-everywhere.test.ts) | Borrar en todas partes: sin clave no borra, la clave se cambia con la de ahora, un servicio detrás de otro y después Minigit, se para en el primer fallo (el proyecto sigue en Minigit y al repetir lo ya borrado cuenta como hecho), un repositorio suelto solo en su cuenta y nunca uno de un proyecto, bloqueo tras cinco claves malas |
| [test/infrastructure/delete-key.test.ts](test/infrastructure/delete-key.test.ts) | La clave para borrar en disco: solo huella scrypt con sal nueva cada vez |
| [test/application/projects.test.ts](test/application/projects.test.ts) | Inicio: una pestaña por cuenta, tuyos y compartidos, el mismo nombre en otra cuenta, una cuenta que falla, cómo está cada proyecto en cada servicio y su carpeta, listas guardadas un minuto sin quedarse viejas, archivar y desarchivar |
| [test/infrastructure/link-folder.test.ts](test/infrastructure/link-folder.test.ts) | Hazlo por mí con git real: vista previa sin tocar la carpeta (node_modules, .env, .gitignore), primer commit y subida de ramas y etiquetas, carpeta dentro de otro proyecto, historia distinta, sin nombre de git |
| [test/infrastructure/hidden-repositories.test.ts](test/infrastructure/hidden-repositories.test.ts) | Repositorios ocultos en disco: se guardan, se quitan, sobreviven a reiniciar, a la vez no se pisan, un archivo con basura no rompe |
| [test/infrastructure/startup.test.ts](test/infrastructure/startup.test.ts) | Bloqueo de la carpeta de datos con latido y su recuperación, comprobación de git |

## Pruebas de ataque (`scripts/ataques/`)

Scripts que atacan un Minigit real en local (sin red: las plataformas son repositorios en disco). No son tests automáticos: imprimen resultados y hay que leerlos. `npm run ataques` los ejecuta todos; `node scripts/ataques/todos.ts 07 11` solo esos. Cada uno se puede lanzar suelto con `node scripts/ataques/<archivo>`.

| Script | Ataque | Resultado esperado |
| --- | --- | --- |
| 01-http-y-autenticacion | Hosts falsos (DNS rebinding), tokens y cookies falsos, `Origin` raro, rutas para leer archivos, cuerpos enormes o malformados, inyección en remotos, fuerza bruta del inicio de sesión | Todo `OK`, salvo los falsos positivos de abajo. 0 errores internos |
| 02-git-hook-datos-concurrencia | Inyección de opciones en ssh, secuencias de escape desde una plataforma, basura en el hook, 300 ramas falsas, 25 altas en paralelo, datos dañados en disco | git bloquea ssh; detalle sin escapes (lo limpia la aplicación, el adaptador solo no); hook sin commits inexistentes; 26 espejos guardados; datos dañados → 500 con motivo en el registro |
| 03-limites-windows | Nombre de 64 caracteres con carpeta de datos larga | 201 |
| 04-recursos-json-objetos-git | 300 × 1 MB sin token, 1000 conexiones colgadas, JSON de 400.000 niveles, clientes que cortan, etiqueta anotada, árbol o blob como commit | 413 inmediato; `/healthz` responde; 400; 0 errores; objetos que no son commit → 400 |
| 05-migracion-fetch-fallido | El origen de la migración tiene una rama imposible de escribir | La migración falla, no deja ramas, y al arreglar el origen se repite bien |
| 06-avisos-desordenados-y-rendimiento | Aviso tardío de un commit antiguo, `/push` de una rama que Minigit no tiene, ramas Unicode, estado de 24 MB, altas con lecturas continuas | "ya estaba sincronizado"; 400; Unicode replicado; listado de 0,3 MB; 40/40 |
| 07-sesiones-fuerza-bruta-entorno-git | Cookie tras cerrar sesión, 300 tokens por Bearer, `GIT_DIR` heredado, gestor de credenciales del sistema | 401; 429 tras 10 fallos; nada escrito en el otro repositorio; gestor no usado |
| 08-autobloqueo-y-push-durante-migracion | Push mientras una migración espera a un origen lento; 10 errores de token y luego un push | Push rechazado con el motivo; el hook sigue replicando |
| 09-caida-durante-migracion | Servidor que muere a mitad de migración | Al arrancar se recupera y el siguiente push se replica |
| 11-push-con-servidor-apagado | Push a Minigit con el servidor parado | Ramas "sin replicar" al volver; sincronizar las replica |
| 12-cambio-de-puerto-y-repo-borrado | 50 espejos; cambio de puerto; un repositorio borrado a mano | Listados rápidos; push replicado tras cambiar de puerto; listar da 200 |
| 13-bloqueo-tras-caida | Bloqueo de la carpeta de datos abandonado (mismo PID, PID reutilizado, otro equipo, formato antiguo) | Arranca: al instante con el mismo PID, en unos 30 s en los demás (tarda unos 2 min) |
| 14-mover-carpeta-de-datos | Mover la carpeta de datos; coste de la reparación con 50 espejos | `hooksPath` nuevo y push replicado; reparación de menos de 2 s |
| 15-nombres-de-rama-enganosos | Ramas con caracteres bidireccionales, C1, de ancho cero o separadores Unicode | git las acepta; Minigit las rechaza |
| 16-repositorio-compartido | Segundo espejo con el mismo repositorio escrito de otras formas | Rechazado |
| 19-git-por-http | Rutas raras en `/git`, protocolos v2 y v0, 10 push simultáneos por HTTP, push cortados a mitad, fuerza bruta de la contraseña | 404; ambos clonan; 10/10 sincronizados; ningún proceso git colgado; 429 tras 10 fallos |
| 21-gestion-concurrente | Renombrar con 6 push por HTTP a la vez, borrar mientras sincroniza, dos renombres al mismo nombre | 6/6 aceptados y 0 perdidos; borrado limpio; 200 y 409 |
| 22-puesta-al-dia-concurrente | Puesta al día consultando las plataformas cada 50 ms mientras llegan push por el hook, ramas nuevas creadas en las plataformas y avances seguidos de `main` en una plataforma, sin webhooks (`ROUNDS`) | Todo igual en Minigit y en las tres plataformas, 0 divergencias, 0 errores. Puede quedar en el registro un aviso de divergencia pasajera: la plataforma iba por delante mientras Minigit replicaba, y se resuelve en la siguiente consulta |
| 23-resolver-divergencias | Dos resoluciones a la vez con la misma confirmación, push a Minigit y a la plataforma durante la resolución, `keep` como `__proto__`, confirmaciones enormes (`ROUNDS`) | 0 resoluciones dobles, 0 commits aceptados perdidos, 0 respuestas 5xx |
| 24-borrar-ramas-y-etiquetas | Dos borrados a la vez, push a Minigit y a la plataforma durante el borrado, una vuelta de consulta de plataformas después, la rama por defecto, nombres raros (`ROUNDS`) | 0 borrados dobles, 0 commits perdidos, 0 ramas que reaparecen, `main` intacta, 0 respuestas 5xx |
| 25-servidor-lfs | 20 subidas simultáneas del mismo objeto con descargas a la vez, subidas cortadas, contenido falso, objetos demasiado grandes (con y sin `Content-Length`), rutas raras, lotes de 1001 objetos, JSON muy anidado | Ningún objeto corrupto ni a medias, 0 temporales, 422/413/404, 0 respuestas 5xx |
| 26-explorador | Rutas para salir del repositorio (codificadas, absolutas, de Windows), ramas y commits con forma de opción, un enlace simbólico a los secretos, un commit de 120.000 líneas, paginación absurda, 30 descargas cortadas, 60 peticiones a la vez | Ninguna 200 fuera del repositorio, el enlace se ve como texto, diferencias cortadas, 0 procesos git colgados, 0 secretos, 0 respuestas 5xx |
| 27-panel-descargas-actualizaciones | Carpetas de trabajo inválidas (discos, sistema, archivo, UNC, inexistente); descargas con nombres peligrosos (`..`, separadores, `con`, `nul`, `.git`, punto final); la carpeta de trabajo borrada; 60 esperas del progreso a la vez y valores raros; cambiar y ocultar con datos malos; firmas que intentan inyectar configuración de git; respuestas maliciosas del servidor de versiones (http, file://, huella mal formada, JSON roto) y descargas alteradas, cortadas o con error | Todo 4xx, nada fuera de la carpeta de trabajo, la configuración de git intacta, las esperas responden, nunca se instala una descarga mala ni queda a medias, sin 5xx ni errores internos |
| 17-fuzzer | Peticiones aleatorias a toda la API con operaciones git reales (`N`, `SEED`) | 0 respuestas 5xx, 0 errores internos |
| 18-concurrencia-e-invariantes | 8 trabajadores en paralelo con push reales, migraciones, reintentos, etiquetas y sincronizaciones (`OPS`, `SEED`) | 0 errores; ninguna rama "sincronizada" distinta en las plataformas; ninguna falsa alarma |

### Falsos positivos conocidos

- **01:** `127.1`, `0x7f.0.0.1` y `2130706433` dan 200 porque son formas de escribir 127.0.0.1. El Host duplicado da 200 porque Node usa el primero. `/index.html/..` se normaliza a `/`. Tras 10 fallos, el token correcto da 429 desde esa dirección: es lo previsto.
- **04:** el pico de memoria lo mide el propio proceso atacante. Las ramas `Feature` y `feature` fallan en el git del cliente en Windows, no en Minigit. La rama de 266 caracteres no se puede crear en Windows.
- **06:** `/push` de un commit antiguo da 200 y no cambia nada: Minigit replica la punta actual de la rama.
- **18:** algunos push reales fallan porque varios trabajadores empujan a la misma rama, y una rama puede acabar en divergencia si la plataforma de origen tenía otra historia. Es correcto.

### Trucos

- En Windows, miles de conexiones nuevas agotan los puertos locales (`EADDRINUSE` al conectar, en el cliente). Los scripts reutilizan conexiones; si aun así pasa, espera dos minutos.
- Cada script usa su propio puerto (49xx) y una carpeta temporal que borra al acabar.
- Al terminar, Node en Windows puede imprimir `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`. Es de libuv al salir con `process.exit`, no de Minigit.
- Los scripts no los comprueba `tsc`. Si cambias una firma de `src/`, ejecútalos.

## Hoja de ruta: interfaz y programa completo

Objetivo: que Minigit haga todo lo que hace GitHub Swap y más. Decisiones: lo que toca el ordenador solo existe con Minigit en local (escuchando en este equipo); las acciones sobre un espejo se aplican en todas sus plataformas a la vez, con el resultado de cada una; las issues se ven y gestionan por plataforma, sin sincronizarlas. Un commit por punto.

1. Hecho. Interfaz nueva: navegación (Panel, Espejos, Cuentas, Este equipo, Actividad, Ajustes), estilo de GitHub Swap, modo oscuro, búsqueda y filtros, accesible con teclado.
2. Hecho. Panel: resumen de todos los espejos (sincronizados, pendientes, divergencias), última puesta al día, avisos.
3. Hecho. Explorador del repositorio de cada espejo: ramas, etiquetas, commits por rama, detalle de un commit con sus cambios, archivos y README.
4. Hecho. Cuentas: cada conector con su estado, sus repositorios por la API y "convertir en espejo" un repositorio que ya existe (crea los demás y hace la primera migración).
5. Hecho. Ajustes del repositorio en todas las plataformas: visibilidad, descripción, nombre, archivar, rama por defecto.
6. Hecho. Colaboradores por plataforma: ver, invitar, quitar, cancelar invitaciones.
7. Hecho. Issues por plataforma: ver, crear, cerrar y reabrir. Pull requests de cada plataforma (solo lectura).
8. Hecho. Actividad: historial de todo (push, réplicas, avisos, resoluciones, borrados) con filtros.
9. Hecho. Este equipo (solo en local): buscar los repositorios del disco, con qué cuenta trabaja cada uno y si apuntan a Minigit.
10. Hecho. Este equipo: clonar un espejo en una carpeta y convertir un clon existente para que haga push a Minigit.
11. Hecho. Este equipo: estado de cada proyecto (cambios sin subir, por delante o por detrás), pull, commit y push, descartar cambios, ignorar archivos.
12. Hecho, y después simplificado: la identidad por carpeta y por proyecto y las claves SSH se quitaron. Queda tu firma (identidad global de git) en Ajustes.
13. Hecho. Ajustes: tu firma, carpeta de trabajo, app de escritorio, conectores, puesta al día y apariencia.
14. Hecho. Compartir un repositorio: copiar la dirección pública del repositorio en cada plataforma (una o todas), con su visibilidad y el git clone de cada una.
15. Hecho. App de escritorio: en segundo plano en cada equipo (sin Render), icono en la bandeja de Windows con avisos, arranque al iniciar sesión, una sola por equipo, entrada sin token, cuentas configurables desde la interfaz con las credenciales cifradas (DPAPI, Llavero, Secret Service o archivo).
16. Hecho. Minigit.exe: un solo ejecutable (aplicaciones de un solo ejecutable de Node: esbuild, postject, rcedit) con la app, la interfaz y el icono dentro; instalar copia a Programs y actualiza; doble clic sin consola; scripts/exe-check.ts lo prueba de verdad y la CI lo construye en Windows.
17. Hecho. Convertir muchos repositorios en espejos a la vez, en segundo plano.
18. Hecho. Inicio ("tus proyectos"): sustituye a Panel y Espejos; pestañas Minigit, una por cuenta y compartidos; pasar a Minigit, archivar, ocultar; Hazlo por mí (conectar carpeta, bajar, abrir, nuevo proyecto desde una carpeta).
19. Hecho. Cuentas: solo las conectadas (o "sin cuentas"), + Añadir cuenta con desplegable por servicio, ventana que explica cómo crear el token y abre su página en el navegador de siempre, varias cuentas del mismo servicio con nombre, Cambiar token y Quitar; Ver repositorios pasa a la pestaña de cada cuenta en Inicio.
20. Hecho. Borrar en todas partes desde Inicio: un proyecto en cada servicio (uno tras otro, parando en el primer fallo) y después en Minigit, o un repositorio suelto tuyo; con una clave para borrar puesta en Ajustes (solo su huella scrypt en delete-key.json, cinco fallos bloquean 5 min). GitHub pide delete_repo; GitLab.com lo guarda 30 días y deja de listarse.

## Solo app de escritorio

Minigit empezó pensado para desplegarse en un servidor (Render) y pasó a ser una app de escritorio. Se quitó todo lo del modo servidor: Docker y Render, el arranque como servidor (`src/main.ts`), los webhooks de las plataformas (los cambios hechos en ellas se ven consultándolas cada pocos minutos), la dirección pública, el proxy de confianza, los avisos por correo, la pantalla para entrar con el token (la ventana entra con un código de un solo uso; el token sigue usándose por dentro: hooks, instalador y la API) y el resumen del antiguo Panel.

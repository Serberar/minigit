# Minigit

**Español** · [English](README.en.md)

App de escritorio para Windows y Linux que mantiene tus repositorios iguales en todas tus cuentas de git: GitHub, GitLab y Forgejo (como Codeberg). Haces un `git push` y Minigit lo copia a todas. Desde la misma app pasas tus proyectos de una cuenta a otra, los descargas, los archivas, los haces privados o los borras, sin entrar en la web de ningún servicio.

Funciona en tu ordenador, en segundo plano, con un icono junto al reloj. No hay ningún servidor intermedio: tus tokens y tu código solo salen de tu equipo hacia tus propias cuentas.

## Documentación

- [Guía de uso](docs/guia.md): cada pantalla y lo que puedes hacer en ella, con los problemas frecuentes.
- [Cómo funciona](docs/como-funciona.md): qué pasa con cada push, la puesta al día, qué guarda, la seguridad y cómo está hecho.
- [Tokens](docs/tokens.md): cómo crear paso a paso el token de GitHub y el de GitLab, y los permisos exactos que necesita cada uno.

## Qué hace

- **Un push, todas las cuentas.** Cada proyecto de Minigit tiene su copia en cada cuenta. Tu carpeta hace push a Minigit y Minigit lo replica en todas a la vez. Si una no responde, lo reintenta solo; si alguna tiene cambios distintos, no sobrescribe nada y te deja elegir.
- **Inicio, el panel de tus proyectos.** Una pestaña con los que lleva Minigit, otra por cada cuenta conectada (los que todavía solo están allí) y otra con los compartidos contigo. Marcas uno o varios y eliges arriba qué hacer:
  - *Pasar a Minigit*: lo crea en tus otras cuentas con todo su contenido (ramas y etiquetas) y desde entonces las mantiene iguales. Con muchos a la vez lo hace en segundo plano.
  - *Descargar* a tu carpeta de trabajo, *Abrir en la web*, *Archivar* / *Desarchivar*, *Hacer privado* / *Hacer público*, *Ocultar* / *Mostrar*.
  - *Borrar*: lo borra de verdad en todas sus cuentas y en Minigit, por ejemplo para limpiar repositorios viejos. Pide tu clave para borrar y nunca toca las carpetas de tu ordenador.
  - Solo se ven las acciones que valen para lo que has marcado.
- **La página de cada proyecto.** Ramas y su estado en cada cuenta, código, commits, etiquetas, issues, pull requests, personas con acceso y configuración (nombre, descripción, visibilidad, rama por defecto, archivado), todo en todas las cuentas a la vez.
- **Este equipo.** Los proyectos git de tu ordenador y a dónde hace push cada uno. Con un clic, *Conectar a Minigit*. Cada proyecto tiene su página con:
  - sus cambios (y lo que cambió en cada archivo), y guardar y subir;
  - traer lo nuevo y los últimos commits;
  - y ramas: cambiar, crear, juntar en la principal con vista previa y choques, y borrar.
- **Cuentas.** Añades cada cuenta con su token, y la propia app te dice cómo crearlo y te abre la página. Comprueba los permisos de cada token y, si falta alguno, te dice cuál y dónde configurarlo en ese servicio. Puedes tener varias del mismo servicio.
- **Actividad.** Todo lo que ha pasado: cada push replicado, conversiones, cambios hechos desde la app, borrados y problemas.
- **Ajustes.** Tu carpeta de trabajo, tu firma en los commits, la clave para borrar, el arranque con Windows y la apariencia.
- **Avisos y actualizaciones.** Te avisa junto al reloj si un cambio no llega a alguna cuenta o si hay una versión nueva, que se instala con un botón.

## Instalación

1. Descarga `Minigit.exe` de la última versión, en la sección *Releases* de este repositorio.
2. Ábrelo una vez. Se instala para tu usuario (no pide permisos de administrador), crea accesos directos en el menú Inicio y en el escritorio, y queda configurado para arrancar al iniciar sesión.
3. Se abre en su propia ventana. Al cerrarla sigue funcionando en segundo plano: el icono junto al reloj la vuelve a abrir.

Necesita Windows 10 u 11 y git instalado.

En **Ubuntu o Debian** (64 bits), descarga el `.deb` de la última versión e instálalo con `sudo apt install ./minigit_*_amd64.deb`; trae git como dependencia y queda en el menú de aplicaciones. En Linux no hay icono en la bandeja: los avisos salen como notificaciones y Minigit se cierra desde Ajustes.

## Primeros pasos

1. **Cuentas → Añadir cuenta**, y elige el servicio. La ventana te abre la página para crear el token y te dice qué marcar:
   - GitHub: un token clásico con `repo` y `workflow`, y `delete_repo` si quieres poder borrar repositorios desde Minigit.
   - GitLab: un token con `api` y `write_repository` (ya vienen marcados).
   - Forgejo / Codeberg: lectura y escritura en `repository` e `issue`, y lectura en `user` y `organization`.

   El paso a paso completo está en [Tokens](docs/tokens.md).
2. **Ajustes → Carpeta de trabajo**: la carpeta donde guardas tus proyectos.
3. **Inicio → pestaña de tu cuenta**: marca los proyectos (o *Marcar todos*) y pulsa *Pasar a Minigit*.
4. **Este equipo**: conecta a Minigit las carpetas de tu ordenador. A partir de ahí trabajas como siempre: `git commit` y `git push`.

## Cómo funciona, en corto

| Qué pasa al hacer push | Estado | Qué hace Minigit |
| --- | --- | --- |
| Todas las cuentas aceptan el cambio | Al día | Nada más |
| Alguna no responde | Pendiente | Lo reintenta solo cada minuto hasta que llega |
| Alguna tiene commits que no están en las demás | Cambios distintos | No sobrescribe nada: te enseña las diferencias y eliges cuál vale |

- **Cambios hechos directamente en un servicio** (por ejemplo, un merge en la web de GitHub): Minigit mira cada 10 minutos si hay algo nuevo y lo copia a las demás cuentas.
- **Con Minigit cerrado** tu push no se pierde: se replica en cuanto lo vuelves a abrir.
- **Proyectos archivados**: no admiten cambios, y Minigit rechaza el push diciéndote cómo desarchivarlo.
- **Nunca reescribe historia**: no acepta push forzados ni borra nada sin preguntarte.

Más detalle en [Cómo funciona](docs/como-funciona.md).

## Borrar repositorios

*Borrar*, en Inicio, elimina un proyecto en todas sus cuentas y después en Minigit (o un repositorio tuyo que solo está en una cuenta). Para que no pase por error:

- Pide tu **clave para borrar**, que pones una vez en *Ajustes*. Solo se guarda una huella cifrada de ella, y tras cinco intentos fallidos se bloquea cinco minutos.
- Antes de borrar enseña exactamente qué se borra y dónde.
- Borra una cuenta detrás de otra y se para en el primer fallo, para que nunca quede un proyecto a medias sin saberlo.
- Las carpetas de tu ordenador no se tocan.

En GitHub el borrado es inmediato y definitivo, y el token necesita el permiso `delete_repo`. En gitlab.com el proyecto se puede recuperar durante 30 días.

## Actualizaciones

Minigit mira al arrancar, y luego una vez al día, si hay una versión nueva. Si la hay, te avisa junto al reloj y en la app, con un botón *Actualizar*: descarga la versión nueva, comprueba que es la publicada (su huella SHA-256) y se reinstala sola. También puedes comprobarlo a mano con *Buscar actualizaciones*, abajo en el menú.

## Qué guarda y dónde

Todo está en `%LOCALAPPDATA%\Minigit`:

- `repos`: un repositorio por proyecto.
- `minigit.db`: los proyectos, su estado y la actividad.
- `secrets`: tus tokens, cifrados con la protección de datos de Windows (solo tu usuario de Windows puede descifrarlos).
- `delete-key.json`: la huella de tu clave para borrar (nunca la clave).
- `minigit.log`: el registro, por si algo falla.

La app se instala en `%LOCALAPPDATA%\Programs\Minigit`.

## Seguridad y privacidad

- Minigit solo escucha en tu propio equipo (127.0.0.1) y la ventana entra con un código de un solo uso.
- Cada token se usa solo con su servicio y nunca se escribe en tus carpetas: para descargar un repositorio privado se pasa a git solo durante esa descarga.
- Lo único que Minigit consulta por su cuenta, aparte de tus servicios, es si hay una versión nueva.
- Las versiones se compilan en GitHub Actions a partir de este código y se publican a mano; la app solo instala un `.exe` cuya huella coincide con la publicada.

## Desarrollo

Necesitas Node.js 24 y git.

```text
npm install
npm run desktop       la app de escritorio desde el código
npm run check         tipos y todas las pruebas
npm run ui            la interfaz completa en un navegador sin ventana
npm run ataques       pruebas de ataque (entradas malas, concurrencia, caídas)
npm run exe           compila dist/Minigit.exe
npm run deb           en Linux, compila dist/minigit_<versión>_amd64.deb
npm run exe:check     prueba el ejecutable compilado
```

El código sigue una arquitectura hexagonal: el dominio y los casos de uso no dependen de ningún servicio concreto. Cada servicio es un conector independiente, y una prueba de arquitectura falla si alguna capa se salta sus reglas.

### Publicar una versión

1. Cambia `version` en `package.json`.
2. `git commit`, `git tag vX.Y.Z` y `git push origin main vX.Y.Z`.
3. GitHub Actions pasa las pruebas, compila y prueba el `.exe`, y deja la release en borrador.
4. Revísala y publícala: las copias instaladas avisarán de la versión nueva.

## Licencia

[MIT](LICENSE).

Creado por Sergio Bernabé.

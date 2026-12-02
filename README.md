# Minigit

App de escritorio para Windows que mantiene tus repositorios iguales en todas tus cuentas de git (GitHub, GitLab y Forgejo, como Codeberg). Haces un `git push` y Minigit lo copia a todas. Desde la misma app pasas tus proyectos de una cuenta a otra, los descargas, los archivas o los haces privados, sin entrar en la web de ningún servicio.

Funciona en tu ordenador, en segundo plano, con un icono junto al reloj. No hay ningún servidor intermedio: tus tokens y tu código no salen de tu equipo más que hacia tus propias cuentas.

## Qué hace

- **Un push, todas las cuentas.** Cada proyecto de Minigit tiene su copia en cada servicio. Tu carpeta hace push a Minigit y Minigit lo replica en todos a la vez.
- **Inicio, el panel de tus proyectos.** Una pestaña con los que lleva Minigit, otra por cada cuenta conectada (los que todavía solo están allí) y otra con los compartidos contigo. Marcas uno o varios y eliges arriba qué hacer:
  - *Pasar a Minigit*: lo crea en tus otras cuentas con todo su contenido (ramas y etiquetas) y desde entonces los mantiene iguales. Con muchos a la vez lo hace en segundo plano, de uno en uno. Los archivados quedan archivados también en las copias, y las copias conservan el nombre del original.
  - *Descargar* a tu carpeta de trabajo, *Abrir en la web*, *Archivar* / *Desarchivar*, *Hacer privado* / *Hacer público*, *Ocultar* / *Mostrar*.
  - *Borrar*: borra de verdad un proyecto en todos sus servicios y en Minigit (o un repositorio suelto en su cuenta), por ejemplo para limpiar repos viejos. Pide tu *clave para borrar*, que pones una vez en Ajustes, y avisa de que no se puede deshacer. Las carpetas de tu ordenador no se tocan. En GitHub el token necesita además el permiso `delete_repo`; GitLab guarda lo borrado 30 días antes de eliminarlo del todo.
  - Solo se ven las acciones que valen para lo que has marcado.
- **Este equipo.** Los proyectos git de tu ordenador y a dónde hace push cada uno: con un clic, *Conectar a Minigit* (tu `origin` pasa a ser Minigit y el de antes se guarda como `plataforma`). *Conectar una carpeta* engancha a un proyecto una carpeta que aún no usa git: hace el primer commit y lo sube. Cada proyecto tiene su página con sus cambios, traer, guardar y subir, descartar e ignorar archivos.
- **Cuentas.** Añades cada cuenta con su token, y la propia app te dice cómo crearlo y te abre la página. Puedes tener varias del mismo servicio.
- **Actividad.** Todo lo que ha pasado: cada push replicado, conversiones, cambios hechos en las plataformas, problemas.
- **Ajustes.** Tu firma en los commits (nombre y correo de git), tu carpeta de trabajo, el arranque con Windows y la apariencia.

## Cómo funciona

Cada proyecto de Minigit es un repositorio en tu equipo con una copia en cada cuenta. Al recibir un push, Minigit lo envía a todas:

| Qué pasa | Estado | Qué hace Minigit |
| --- | --- | --- |
| Todas aceptan el cambio | Al día | Nada más |
| Alguna no responde | Pendiente | Lo reintenta solo hasta que llega |
| Alguna tiene commits propios que no están en las demás | Cambios distintos | No sobrescribe nada: te enseña las diferencias y eliges cuál vale |

- **Cambios hechos directamente en un servicio** (por ejemplo, un merge en la web de GitHub): Minigit mira cada pocos minutos si hay algo nuevo y lo copia a las demás.
- **Con Minigit cerrado** tu push no se pierde: queda guardado y se replica en cuanto lo vuelves a abrir.
- **Proyectos archivados**: no admiten cambios, y Minigit rechaza el push diciéndote cómo desarchivarlo.
- **Nunca reescribe historia**: no acepta push forzados ni borra nada sin preguntarte.

## Instalación

1. Descarga `Minigit.exe` de la última versión, en la sección *Releases* de este repositorio.
2. Ábrelo una vez. Se instala para tu usuario (no pide permisos de administrador), crea los accesos directos en el menú Inicio y en el escritorio, y queda configurado para arrancar al iniciar sesión.
3. Se abre en su propia ventana. Al cerrarla sigue funcionando en segundo plano: el icono junto al reloj la vuelve a abrir.

Necesita Windows 10 u 11 y git instalado.

## Primeros pasos

1. **Cuentas → Añadir cuenta**, y elige el servicio. La ventana te abre la página para crear el token y te dice qué marcar:
   - GitHub: un token clásico con `repo` y `workflow`.
   - GitLab: un token con `api` y `write_repository` (ya vienen marcados).
   - Forgejo / Codeberg: lectura y escritura en `repository` e `issue`, y lectura en `user` y `organization`.
2. **Inicio → pestaña de tu cuenta**: marca los proyectos (o *Marcar todos*) y pulsa *Pasar a Minigit*.
3. **Este equipo**: conecta a Minigit las carpetas de tu ordenador. A partir de ahí trabajas como siempre: `git commit` y `git push`.

## Actualizaciones

Minigit mira al arrancar, y luego una vez al día, si hay una versión nueva. Si la hay, te avisa junto al reloj y en la app, con un botón *Actualizar*: descarga la versión nueva, comprueba que es la publicada (su huella SHA-256) y se reinstala sola. También puedes comprobarlo a mano con *Buscar actualizaciones*, abajo en el menú.

## Qué guarda y dónde

Todo está en `%LOCALAPPDATA%\Minigit`:

- `repos`: un repositorio por proyecto.
- `minigit.db`: los proyectos, su estado y la actividad.
- `secrets`: tus tokens, cifrados con la protección de datos de Windows (solo tu usuario de Windows puede descifrarlos).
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
npm run exe:check     prueba el .exe compilado
```

El código sigue una arquitectura hexagonal: el dominio y los casos de uso no dependen de ningún servicio concreto. Cada servicio es un conector independiente, y una prueba de arquitectura falla si alguna capa se salta sus reglas.

### Publicar una versión

1. Cambia `version` en `package.json`.
2. `git commit`, `git tag vX.Y.Z` y `git push origin main vX.Y.Z`.
3. GitHub Actions pasa las pruebas, compila y prueba el `.exe`, y deja la release en borrador.
4. Revísala y publícala: las copias instaladas avisarán de la versión nueva.

## Licencia

MIT.

Creado por Sergio Bernabé.

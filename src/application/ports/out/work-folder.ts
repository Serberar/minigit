// La carpeta de trabajo del usuario (por ejemplo C:\Users\yo\Proyectos): ahí se descargan sus proyectos y ahí se
// buscan los que ya tiene en el ordenador. Solo existe con Minigit en local.
export interface WorkFolderStore {
  // null si aún no la ha elegido.
  get(): Promise<string | null>;
  set(path: string | null): Promise<void>;
}

// La cabecera con la que git se identifica ante un servicio (con el token de su cuenta), o null si no tiene.
// Solo se usa durante una descarga: nunca se guarda en la carpeta descargada.
export interface RemoteAuth {
  authHeader(platform: string, remote: string): string | null;
}

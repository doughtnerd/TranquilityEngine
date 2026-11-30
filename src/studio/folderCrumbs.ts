// How the Studio writes a folder as a breadcrumb ("sfx › cars"), in tooltips, search rows and toasts on every screen
// (ADR 0554): project folders, take folders and the `folder` fields of snapshots and test scenes alike.

/** The breadcrumb separator. */
const SEP = " › ";

/** A folder as a breadcrumb ("sfx › cars"); `top` names the top level (""). */
export const folderCrumbs = (folder: string, top = "Top level"): string => (folder ? folder.split("/").join(SEP) : top);

/** An item named `name` in `folder` as a breadcrumb ("sfx › cars › engine"); just its name at the top level. */
export const crumbsTo = (folder: string, name: string): string => (folder ? `${folderCrumbs(folder)}${SEP}${name}` : name);

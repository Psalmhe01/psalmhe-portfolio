import { publicImage } from "../publicMediaClient";

const heroPics = ["hero-1", "hero-2", "hero-3", "hero-4"].map(publicImage);
const logoAbt = ["logo", "logo-alt", "about"].map(publicImage);
export { heroPics, logoAbt };

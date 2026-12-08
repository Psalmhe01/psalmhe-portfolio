export const CLOUDINARY_DELIVERY = "https://res.cloudinary.com/dwzx3jib2/image";

export const PUBLIC_IMAGES = {
  about: "v1779201522/AboutIMG_u32bgh.jpg",
  "hero-1": "v1779201524/herop1_bdzllz.jpg",
  "hero-2": "v1779201526/herop2_k7zlxp.jpg",
  "hero-3": "v1779201525/herop3_fnwho3.jpg",
  "hero-4": "v1779201530/herop4_q48isn.jpg",
  logo: "v1779201525/psalmhe_zo3xro.png",
  "logo-alt": "v1779201525/psalmhe2_gmjjpn.png",
  welcome: "v1779201526/welcome_exsnoc.jpg",
  booking: "v1779189503/galleries/psalmhe-images/ej1d4kgglcvtermouajq.jpg",
  "architecture-slide": "galleries/AM/AM1.jpg",
  "moments-slide": "galleries/CM/CM1.jpg",
  "culture-slide": "galleries/CP/CP1_m5lpcy.jpg",
  "portraits-slide": "galleries/EP/EP1_kk3szp.jpg",
  "fashion-slide": "galleries/EPH/EPH1_jyjy9m.jpg",
  "monochrome-slide": "galleries/TM/TM1_t27nxj.jpg",
};

export const PORTFOLIO_TAGS = ["am-gallery", "cm-gallery", "cp-gallery", "ep-gallery", "eph-gallery", "tm-gallery"];
export const staticRoot = alias => `static/${alias}`;
export const manifestKey = tag => `collections/${tag}.json`;
export const cloudinaryOriginal = path => `${CLOUDINARY_DELIVERY}/upload/${path}`;
export const cloudinaryList = tag => `${CLOUDINARY_DELIVERY}/list/${tag}.json`;
export const listedOriginal = ({ version, public_id, format }) =>
  cloudinaryOriginal(`v${version}/${public_id.split("/").map(encodeURIComponent).join("/")}.${format}`);

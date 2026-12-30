/**
 * @internal Images as they are stored (task D13a): 8 bits a channel, each colour beside its alpha and not multiplied by
 * it, and no colour profile applied. A `.env` file's WebP images are RGBD, a colour and what to divide it by, which a
 * 2D canvas would round: it keeps colours multiplied.
 *
 * The platform decodes to an `ImageBitmap`, the one Babylon gives its own texture (`premultiplyAlpha` and
 * `colorSpaceConversion` "none"), so the texels are those it shows. WebGL takes such a bitmap as it is, whatever its
 * unpack settings say (WebGL 1 section 5.14.8, "ImageBitmap"), into an rgba8 texture that is read back byte for byte;
 * no 2D canvas is between.
 */

/** RGBA, the top row first. */
export interface ExactImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface ExactImages {
  /** Decodes the image file `bytes` of the type `type`; rejects when the platform can't. */
  read(bytes: Uint8Array, type: string): Promise<ExactImage>;
  /** Lets go of what it read them with: a page has few WebGL contexts. */
  close(): void;
}

/** A reader of images, for the images of one file. Throws where there is no WebGL to read them with. */
export function exactImages(): ExactImages {
  const canvas = typeof OffscreenCanvas === "undefined" ? document.createElement("canvas") : new OffscreenCanvas(1, 1);
  const gl = canvas.getContext("webgl2") as WebGL2RenderingContext | null;
  if (!gl) throw new Error("its images are WebP, which are read with WebGL 2, and there is none here; export it with image/png");
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  return {
    async read(bytes, type) {
      const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      const { width, height } = bitmap, data = new Uint8Array(width * height * 4), texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      bitmap.close();
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.deleteTexture(texture);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("an image in it could not be read back");
      return { width, height, data };
    },
    close: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  };
}

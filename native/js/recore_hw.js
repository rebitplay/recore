/*
 * Hardware rendering glue, linked into artifacts built with RECORE_HW_RENDER (--js-library).
 *
 * The host shares its own WebGL2 context: it sets Module.recoreWebGL and calls recore_hw_attach,
 * which lands here. The context is registered with Emscripten's GL layer and made current, so the
 * emulator core's GL calls run on the context the host presents from. After a context loss and
 * restore the same WebGLRenderingContext object is registered again: extensions and Emscripten's
 * helper buffers (client-side vertex arrays) are created afresh, since they died with the context.
 */
addToLibrary({
    recore_js_gl_attach__deps: ['$GL'],
    recore_js_gl_attach: () => {
        const gl = Module['recoreWebGL'];
        if (!gl || typeof WebGL2RenderingContext == 'undefined' || !(gl instanceof WebGL2RenderingContext)) return 0;
        if (gl.isContextLost()) return 0;
        const previous = Module['recoreWebGLHandle'];
        if (previous) {
            if (GL.currentContext && GL.currentContext.handle === previous) GL.makeContextCurrent(0);
            delete GL.contexts[previous];
        }
        const attributes = gl.getContextAttributes() || {};
        const handle = GL.registerContext(gl, {
            alpha: attributes.alpha,
            depth: attributes.depth,
            stencil: attributes.stencil,
            antialias: attributes.antialias,
            premultipliedAlpha: attributes.premultipliedAlpha,
            preserveDrawingBuffer: attributes.preserveDrawingBuffer,
            powerPreference: attributes.powerPreference,
            failIfMajorPerformanceCaveat: attributes.failIfMajorPerformanceCaveat,
            majorVersion: 2,
            minorVersion: 0,
            enableExtensionsByDefault: true,
            explicitSwapControl: false,
            renderViaOffscreenBackBuffer: false,
        });
        if (!handle || !GL.makeContextCurrent(handle)) return 0;
        Module['recoreWebGLHandle'] = handle;
        Module['recoreGlTexture'] = (name) => GL.textures[name] || null;
        return handle;
    },
});

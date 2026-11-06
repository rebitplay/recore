# Flag handling for the melonDS recipe, read after melonDS's own Makefile (make -f Makefile -f this).
# The same as production's web builds (build-cores scripts/build-melonds-web-mic.sh, core.mk):
# drop the Makefile's -O3 -fno-tree-vectorize and -fPIC and use the production flags instead.
override CFLAGS := $(filter-out -O% -fno-tree-vectorize -fPIC,$(CFLAGS)) $(PERF_FLAGS)
override CXXFLAGS := $(filter-out -O% -fno-tree-vectorize -fPIC,$(CXXFLAGS)) $(PERF_FLAGS)
override fpic :=

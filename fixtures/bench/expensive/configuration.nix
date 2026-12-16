{ config, lib, pkgs, ... }: {
  # A large, deeply nested structure built by evaluation alone. This is the
  # cost that matters: the evaluator must walk it, and the inspector must
  # read it without forcing anything that would build.
  options.services.bench = lib.mkOption {
    type = lib.types.attrsOf (lib.types.listOf (lib.types.submodule {
      options = {
        value = lib.mkOption { type = lib.types.str; default = ""; };
        weight = lib.mkOption { type = lib.types.int; default = 0; };
      };
    }));
    default = {};
  };

  config = {
    fileSystems."/" = { device = "/dev/sda1"; fsType = "ext4"; };
    boot.loader.grub.enable = true;
    boot.loader.grub.devices = [ "/dev/sda" ];
    system.stateVersion = "26.11";
    networking.hostName = "bench-expensive";

    services.bench = lib.genAttrs (map (i: "group-${i}") (lib.range 1 200))
      (group: lib.genAttrs (map (i: "item-${i}") (lib.range 1 20))
        (item: { value = "${group}-${item}"; weight = builtins.length group + builtins.length item; }));
  };
}
